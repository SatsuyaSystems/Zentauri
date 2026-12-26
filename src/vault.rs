//! Optional application encryption for administrator-provided secrets and saved inputs.
//! The private key is supplied outside the data mount. Portable backups use a
//! separate passphrase, random salt and independent authenticated envelope.
use chacha20poly1305::{
    XChaCha20Poly1305, XNonce,
    aead::{Aead, KeyInit},
};
use rand::{RngCore, rngs::OsRng};
use std::{
    fs,
    io::{Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
    sync::OnceLock,
};
use zeroize::Zeroizing;
type Result<T> = std::result::Result<T, String>;
const MAGIC: &[u8] = b"ZENTAURI-VAULT-1\0";
const PROOF: &[u8] = b"Zentauri installation key check";
const KEY_ERR: &str = "A private 32-byte ZENTAURI_KEY_FILE is required. Restore the original key.";
const AUTH_ERR: &str = "Encrypted data is invalid or the wrong key was supplied.";
static KEY: OnceLock<Zeroizing<[u8; 32]>> = OnceLock::new();
pub fn enabled() -> bool {
    KEY.get().is_some()
}
pub(crate) fn has_envelope(data: &[u8]) -> bool {
    data.starts_with(MAGIC)
}

pub fn initialize(root: &Path) -> Result<()> {
    let check = root.join("vault.check");
    let external = std::env::var_os("ZENTAURI_KEY_FILE").filter(|v| !v.is_empty());
    let local = root.join("installation.key");
    let path = if external.is_none() && crate::flag("ZENTAURI_LOCAL_VAULT")? {
        if !check.try_exists().map_err(|_| KEY_ERR)? && !local.try_exists().map_err(|_| KEY_ERR)? {
            let mut key = Zeroizing::new([0u8; 32]);
            OsRng.fill_bytes(&mut *key);
            let mut temp = tempfile::NamedTempFile::new_in(root).map_err(|_| KEY_ERR)?;
            temp.write_all(&*key)
                .and_then(|_| temp.as_file().sync_all())
                .map_err(|_| KEY_ERR)?;
            temp.persist_noclobber(&local).map_err(|_| KEY_ERR)?;
            fs::File::open(root)
                .and_then(|f| f.sync_all())
                .map_err(|_| KEY_ERR)?;
        }
        Some(local.as_os_str().to_owned())
    } else {
        external
    };
    if let Some(path) = path {
        let path = Path::new(&path);
        if path != local && (!path.is_absolute() || path.starts_with(root)) {
            return Err(KEY_ERR.into());
        }
        let mut file = fs::OpenOptions::new()
            .read(true)
            .custom_flags(nix::libc::O_NOFOLLOW | nix::libc::O_NONBLOCK)
            .open(path)
            .map_err(|_| KEY_ERR)?;
        let meta = file.metadata().map_err(|_| KEY_ERR)?;
        if !meta.is_file() || meta.mode() & 0o077 != 0 || meta.len() != 32 || meta.nlink() != 1 {
            return Err(KEY_ERR.into());
        }
        let mut key = Zeroizing::new([0u8; 32]);
        file.read_exact(&mut *key).map_err(|_| KEY_ERR)?;
        if let Err(k) = KEY.set(key)
            && KEY.get() != Some(&k)
        {
            return Err(KEY_ERR.into());
        }
    }
    if check.try_exists().map_err(|_| KEY_ERR)? {
        let data = fs::read(check).map_err(|_| KEY_ERR)?;
        if !data.starts_with(MAGIC) || open(&data)? != PROOF {
            return Err(KEY_ERR.into());
        }
    } else if enabled() {
        save_private(&check, PROOF)?;
    }
    Ok(())
}
pub fn encrypt(key: &[u8; 32], data: &[u8]) -> Result<Vec<u8>> {
    let cipher = XChaCha20Poly1305::new(key.into());
    let mut nonce = [0u8; 24];
    OsRng.fill_bytes(&mut nonce);
    let encrypted = cipher
        .encrypt(XNonce::from_slice(&nonce), data)
        .map_err(|_| AUTH_ERR)?;
    Ok([MAGIC, &nonce, &encrypted].concat())
}
pub fn decrypt(key: &[u8; 32], data: &[u8]) -> Result<Vec<u8>> {
    let raw = data
        .strip_prefix(MAGIC)
        .filter(|v| v.len() >= 40)
        .ok_or(AUTH_ERR)?;
    let (nonce, body) = raw.split_at(24);
    XChaCha20Poly1305::new(key.into())
        .decrypt(XNonce::from_slice(nonce), body)
        .map_err(|_| AUTH_ERR.into())
}
pub fn seal(data: &[u8]) -> Result<Vec<u8>> {
    encrypt(KEY.get().ok_or(KEY_ERR)?, data)
}
pub fn open(data: &[u8]) -> Result<Vec<u8>> {
    if data.starts_with(MAGIC) {
        decrypt(KEY.get().ok_or(KEY_ERR)?, data)
    } else {
        Ok(data.to_vec())
    }
}
pub fn is_encrypted(path: &Path) -> Result<bool> {
    let mut file = fs::File::open(path).map_err(|_| AUTH_ERR)?;
    let mut buf = [0; MAGIC.len()];
    match file.read_exact(&mut buf) {
        Ok(()) => Ok(buf == MAGIC),
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => Ok(false),
        _ => Err(AUTH_ERR.into()),
    }
}
pub fn save_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let encrypted = if enabled() { Some(seal(bytes)?) } else { None };
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(|_| "Cannot create private file.")?;
    f.write_all(encrypted.as_deref().unwrap_or(bytes))
        .and_then(|_| f.sync_all())
        .map_err(|_| "Cannot save private file.".into())
}
pub fn read_private(path: &Path) -> Result<Vec<u8>> {
    let bytes = fs::read(path).map_err(|_| "Could not read private input.")?;
    open(&bytes)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn private_files_require_the_correct_key() {
        let key = [49; 32];
        let payload = b"value for test";
        let mut a = encrypt(&key, payload).unwrap();
        assert_ne!(a, encrypt(&key, payload).unwrap());
        assert_eq!(decrypt(&key, &a).unwrap(), payload);
        assert!(decrypt(&[0; 32], &a).is_err());
        *a.last_mut().unwrap() ^= 1;
        assert!(decrypt(&key, &a).is_err());
        assert_eq!(open(payload).unwrap(), payload)
    }
}
