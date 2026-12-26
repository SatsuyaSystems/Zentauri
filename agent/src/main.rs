//! Single-controller TLS transport for the local Docker socket.
//! No pairing endpoint exists on the network. Only a host operator supplies trust.
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::{
    env,
    fs::{self, File},
    io::{self, Write},
    net::Ipv4Addr,
    os::unix::fs::{DirBuilderExt, FileTypeExt, OpenOptionsExt},
    path::Path,
    process::{Command, Stdio},
    sync::Arc,
    time::Duration,
};
use tokio::{
    net::{TcpListener, UnixStream},
    sync::Semaphore,
    time::timeout,
};
use tokio_rustls::{
    TlsAcceptor,
    rustls::{
        RootCertStore, ServerConfig,
        pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject},
        server::WebPkiClientVerifier,
    },
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const STATE: &str = "/state/identity";
const SOCKET: &str = "/var/run/docker.sock";

fn store(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = File::options()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

fn identity(root: &Path, peer: &[u8], host: Ipv4Addr) -> Result<()> {
    let dir = root.join("identity");
    if dir.try_exists()? {
        if dir.is_symlink() || fs::read(dir.join("owner.der"))? != peer {
            return Err(
                "This agent is locked to another controller. Restore the original binding.".into(),
            );
        }
        if fs::read_to_string(dir.join("host"))? != host.to_string() {
            return Err("The configured address differs from the original agent identity.".into());
        }
        return Ok(());
    }
    let stage = root.join(".initializing");
    fs::DirBuilder::new().mode(0o700).create(&stage)?;
    let result = (|| -> Result<()> {
        store(&stage.join("owner.der"), peer)?;
        store(&stage.join("host"), host.to_string().as_bytes())?;
        let ok = Command::new("/usr/bin/openssl")
            .args([
                "req",
                "-new",
                "-x509",
                "-noenc",
                "-newkey",
                "ec",
                "-pkeyopt",
                "ec_paramgen_curve:prime256v1",
                "-days",
                "1825",
                "-subj",
                "/CN=Zentauri Agent",
                "-sha256",
                "-addext",
                "basicConstraints=critical,CA:FALSE",
                "-addext",
                "keyUsage=critical,digitalSignature",
                "-addext",
                "extendedKeyUsage=serverAuth",
                "-addext",
                &format!("subjectAltName=IP:{host}"),
                "-outform",
                "DER",
                "-keyout",
                "server.key",
                "-out",
                "server.der",
            ])
            .current_dir(&stage)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .status()?;
        if !ok.success() {
            return Err("Agent certificate generation failed.".into());
        }
        for name in ["server.key", "server.der"] {
            File::open(stage.join(name))?.sync_all()?;
        }
        File::open(&stage)?.sync_all()?;
        fs::rename(&stage, dir)?;
        File::open(root)?.sync_all()?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(stage);
    }
    result
}

fn configuration() -> Result<(TlsAcceptor, Vec<u8>)> {
    let peer =
        STANDARD.decode(env::var("ZENTAURI_PEER").map_err(|_| "Missing controller identity.")?)?;
    if !(128..=2048).contains(&peer.len()) {
        return Err("Invalid controller certificate.".into());
    }
    let mut roots = RootCertStore::empty();
    roots.add(CertificateDer::from(peer.clone()))?;
    let verifier = WebPkiClientVerifier::builder(Arc::new(roots)).build()?;
    let address = env::var("ZENTAURI_HOST")?.parse::<Ipv4Addr>()?;
    identity(Path::new("/state"), &peer, address)?;
    let dir = Path::new(STATE);
    let mut config =
        ServerConfig::builder_with_protocol_versions(&[&tokio_rustls::rustls::version::TLS13])
            .with_client_cert_verifier(verifier)
            .with_single_cert(
                vec![CertificateDer::from(fs::read(dir.join("server.der"))?)],
                PrivateKeyDer::from_pem_file(dir.join("server.key"))?,
            )?;
    config.send_tls13_tickets = 0;
    Ok((TlsAcceptor::from(Arc::new(config)), peer))
}

async fn serve() -> Result<()> {
    if !fs::metadata(SOCKET)?.file_type().is_socket() {
        return Err("Mount the local Docker socket before starting the agent.".into());
    }
    let lock = File::open("/state")?;
    lock.try_lock()
        .map_err(|_| "Another agent owns this state directory.")?;
    let (tls, peer) = configuration()?;
    let owner = Arc::new(peer);
    let listener = TcpListener::bind("0.0.0.0:9001").await?;
    let slots = Arc::new(Semaphore::new(128));
    eprintln!("Zentauri Agent ready. Mutual TLS required. Binding locked.");
    loop {
        let permit = slots.clone().acquire_owned().await?;
        let (client, _) = listener.accept().await?;
        let tls = tls.clone();
        let owner = owner.clone();
        tokio::spawn(async move {
            let _slot = permit;
            let Ok(Ok(mut stream)) = timeout(Duration::from_secs(8), tls.accept(client)).await
            else {
                return;
            };
            let Some(cert) = stream
                .get_ref()
                .1
                .peer_certificates()
                .and_then(|chain| chain.first())
            else {
                return;
            };
            if cert.as_ref() != owner.as_slice() {
                return;
            }
            // Both the TLS proof and the persisted leaf pin must match before socket access.
            let Ok(Ok(mut local)) =
                timeout(Duration::from_secs(5), UnixStream::connect(SOCKET)).await
            else {
                return;
            };
            let _ = tokio::io::copy_bidirectional(&mut stream, &mut local).await;
        });
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    match env::args().nth(1).as_deref() {
        Some("code") => {
            for _ in 0..50 {
                match fs::read(Path::new(STATE).join("server.der")) {
                    Ok(cert) => {
                        println!("zt1.{}", STANDARD.encode(cert));
                        return Ok(());
                    }
                    Err(e) if e.kind() == io::ErrorKind::NotFound => {
                        tokio::time::sleep(Duration::from_millis(100)).await
                    }
                    Err(e) => return Err(e.into()),
                }
            }
            Err("Agent identity unavailable.".into())
        }
        Some("health") => {
            let _ = tokio::net::TcpStream::connect("127.0.0.1:9001").await?;
            Ok(())
        }
        Some(_) => Err("Expected code or health.".into()),
        None => serve().await,
    }
}
