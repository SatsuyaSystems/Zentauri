"""Packaged local data services. Fixed clients, stdin-only secrets and bounded results."""
import csv
import io
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
import recovery as rec
from recovery import require, Problem
import backup

SUPPORTED = {"postgres","mariadb","mysql","mongo","redis"}
SYSTEM = {"information_schema","performance_schema","mysql","sys","postgres","template0","template1","admin","config","local","pg_catalog"}
IDENT = r"[A-Za-z_][A-Za-z0-9_]{0,62}"
LIMIT=2*1024*1024
FAIL = "Database client failed. Check image tools, permissions, credentials, names and constraints."


def available():
    found=[]
    for c in rec.api('containers/json'):
        image=c["Image"].rsplit("/",1)[-1].split(":")[0].split("@")[0]
        if (image in SUPPORTED and not rec.protected(c.get("Labels"))
                and c["State"]=="running" and re.fullmatch(r"[a-f0-9]{64}",c["Id"])):
            found.append(dict(id=c["Id"],name=c["Names"][0].lstrip("/"),kind=image))
    return found


def target(a):
    row=next((x for x in available() if x["id"]==a.get("id")),None)
    require(row,"Select a running, supported database container and refresh.")
    return row


def name(v):
    require(isinstance(v,str) and re.fullmatch(IDENT,v),
            "Use letters, digits and underscores. Start with a letter or underscore.")
    return v


def table(v):
    require(not name(v).lower().startswith(("pg_","sqlite_","system_")), "Internal tables are excluded.")
    return v


def database(v):
    require(name(v).lower() not in SYSTEM,"System databases are protected.")
    return v


def client(row,cmd,payload=b"",file=None):
    if isinstance(payload,str):payload=payload.encode()
    with tempfile.TemporaryFile() as temp:
        result=subprocess.run([*rec.DOCKER,'exec','-i',row["id"],*cmd],env=rec.ENV,
            stdout=file or temp,input=payload,stderr=subprocess.DEVNULL,timeout=500 if file else 32)
        require(not result.returncode, FAIL)
        if file:return
        require(temp.tell()<=LIMIT,"Result is over 2 MiB. Narrow the query or create a backup.")
        temp.seek(0)
        return temp.read().decode("utf8","replace").strip("\n")


def sql(row,db,query,read=True):
    pg=row["kind"]=="postgres"
    if pg:
        cmd=['sh','-ec','export PGPASSWORD="${POSTGRES_PASSWORD:-}" PGPORT=5432 PGOPTIONS="-c statement_timeout=15000 -c lock_timeout=5000"; exec psql -X -q -v ON_ERROR_STOP=1 --csv -U "${POSTGRES_USER:-postgres}" -d "$1"','client',name(db)]
        if read:query="BEGIN READ ONLY;\n"+query+";\nROLLBACK;"
    else:
        binary='mariadb' if row['kind']=='mariadb' else 'mysql'
        cmd=['sh','-ec','export MYSQL_PWD="${MARIADB_ROOT_PASSWORD:-${MYSQL_ROOT_PASSWORD:-}}"; exec '+binary+' --no-defaults --batch --binary-mode --local-infile=0 --default-character-set=utf8mb4 -uroot "$@"','client']
        if db:cmd.append(name(db))
        query="SET SESSION sql_mode='NO_BACKSLASH_ESCAPES';\n"+("START TRANSACTION READ ONLY;\n"+query+";\nROLLBACK;" if read else query)
    output=client(row,cmd,query+"\n")
    if not read:return []
    if pg:return list(csv.DictReader(io.StringIO(output)))
    # Batch mode quotes control characters with backslash escapes.
    def decode(s):
        return re.sub(r"\\([\\nrt0])",lambda m:{"\\":"\\","n":"\n","r":"\r","t":"\t","0":"\0"}[m[1]],s)
    lines=[[decode(v) for v in line.split("\t")] for line in output.split("\n")]
    return [dict(zip(lines[0],line)) for line in lines[1:]]


def quote(v,pg):
    q='"' if pg else chr(96)
    return q+name(v)+q


def literal(v):
    if v is None:return "NULL"
    if type(v) in (bool,int,float):return json.dumps(v,allow_nan=False)
    require(type(v)==str and all(ord(ch)>=32 and ch!="\\" for ch in v),"Use scalar values without newlines or backslashes.")
    return "'"+v.replace("'","''")+"'"


def select_statement(text,pg):
    # Rebuild a deliberately small SELECT grammar. No raw text reaches the client.
    pattern=(r"SELECT\s+(\*|"+IDENT+r"(?:\s*,\s*"+IDENT+r")*)\s+FROM\s+("+IDENT+r")"
        r"(?:\s+WHERE\s+("+IDENT+r")\s*=\s*('[^'\\\n]*'|-?\d{1,20}))?"
        r"(?:\s+ORDER\s+BY\s+("+IDENT+r")(?:\s+(ASC|DESC))?)?(?:\s+LIMIT\s+(\d{1,3}))?\s*;?")
    match=re.fullmatch(pattern,text.strip(),re.I|re.ASCII)
    require(match,"Use SELECT columns FROM table with optional WHERE field = 'value', ORDER BY field and LIMIT 1–200.")
    fields,source,column,value,order,direction,limit=match.groups()
    count=int(limit or 100)
    require(0<count<=200,"Use LIMIT 1–200.")
    fields="*" if fields=="*" else ",".join(quote(field.strip(),pg) for field in fields.split(","))
    result="SELECT "+fields+" FROM "+("public." if pg else "")+quote(table(source),pg)
    if column:result+=" WHERE "+quote(column,pg)+"="+literal(value[1:-1] if value.startswith("'") else int(value))
    if order:result+=" ORDER BY "+quote(order,pg)+" "+(direction or "ASC").upper()
    return result+" LIMIT "+str(count)


def sql_read(row,a):
    pg=row['kind']=='postgres'
    action=a["action"]
    root="postgres" if pg else ""
    if action=='databases':
        q=("SELECT datname AS name,pg_database_size(datname) AS bytes FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY datname"
           if pg else "SELECT s.schema_name AS name,COALESCE(SUM(t.data_length+t.index_length),0) AS bytes FROM information_schema.schemata s LEFT JOIN information_schema.tables t ON s.schema_name=t.table_schema WHERE s.schema_name NOT IN ('information_schema','mysql','performance_schema','sys') GROUP BY s.schema_name")
        return sql(row,root,q)
    if action=='users':
        return sql(row,root,"SELECT rolname AS name,rolsuper AS administrator FROM pg_roles WHERE rolcanlogin LIMIT 200" if pg else
                   "SELECT user AS name,host FROM mysql.user LIMIT 200")
    if action in ('connections','slow'):
        slow=action=='slow'
        q=("SELECT pid,datname AS database_name,usename AS account,state,EXTRACT(EPOCH FROM clock_timestamp()-query_start)::int AS seconds FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid()"+
           (" AND state='active' AND query_start<clock_timestamp()-interval '1 second'" if slow else "")+" ORDER BY seconds DESC LIMIT 200"
           if pg else "SELECT id,db,user,command,time AS seconds,state FROM information_schema.processlist WHERE id<>connection_id()"+
           (" AND time>=1 AND command='Query'" if slow else "")+" ORDER BY time DESC LIMIT 200")
        return sql(row,root,q)
    db=name(a["db"])
    require(db.lower() not in SYSTEM-{'postgres'},"System databases are protected.")
    if action=='tables':
        return sql(row,db,"SELECT relname AS name,pg_total_relation_size(relid) AS bytes,n_live_tup AS estimated_rows FROM pg_stat_user_tables WHERE schemaname='public' ORDER BY relname LIMIT 500"
                  if pg else "SELECT table_name AS name,data_length+index_length AS bytes,table_rows AS estimated_rows FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE' ORDER BY table_name LIMIT 500")
    if action=='columns':
        t=table(a["table"])
        return sql(row,db,"SELECT column_name,data_type,is_nullable FROM information_schema.columns WHERE table_schema="+("'public'" if pg else "DATABASE()")+" AND table_name="+literal(t)+" ORDER BY ordinal_position LIMIT 200")
    if action=='browse':
        t=table(a["table"])
        offset=a.get("offset",0)
        require(type(offset)==int and 0<=offset<=1000000)
        return sql(row,db,"SELECT * FROM "+("public." if pg else "")+quote(t,pg)+" LIMIT 100 OFFSET "+str(offset))
    require(action=='select',"Select a supported database action.")
    return sql(row,db,select_statement(a["sql"],pg))


def records(a):
    rows=a["rows"]
    require(type(rows)==list and 0<len(rows)<=200 and all(type(r)==dict and 0<len(r)<=100 for r in rows),
            "Import one to 200 nonempty JSON objects.")
    return rows


def sql_manage(row,a):
    pg=row["kind"]=="postgres"
    db=database(a["db"])
    target=quote(db,pg)
    root="postgres" if pg else ""
    action=a["action"]
    if action in ("create","drop"):
        sql(row,root,("CREATE" if action=="create" else "DROP")+" DATABASE "+target+";",False)
        return {}
    if action=="import":
        values=records(a)
        keys=list(values[0])
        require(all(set(r)==set(keys) for r in values),"Use the same fields for each row.")
        stmt="INSERT INTO "+("public." if pg else "")+quote(table(a["table"]),pg)
        stmt+=" ("+",".join(quote(k,pg) for k in keys)+") VALUES "
        stmt+=",".join("("+",".join(literal(r[k]) for k in keys)+")" for r in values)+";"
        sql(row,db,stmt,False)
        return {}
    account=name(a["account"])
    require(re.fullmatch(r'zt_[a-z][a-z0-9_]{1,25}',account),"Use a dedicated zt_ account with 2–26 lowercase characters after the prefix.")
    require(action in ('reader','writer','revoke'))
    creating=action!='revoke'
    password=secrets.token_urlsafe(27) if creating else None
    if pg:
        user=quote(account,True)
        grants="SELECT" if action=="reader" else "SELECT,INSERT,UPDATE,DELETE"
        statements=(
          f"CREATE ROLE {user} LOGIN PASSWORD '{password}'; GRANT CONNECT ON DATABASE {target} TO {user}; GRANT USAGE ON SCHEMA public TO {user}; GRANT {grants} ON ALL TABLES IN SCHEMA public TO {user};"+
          (f" GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO {user};" if action=="writer" else "")
          if creating else f"REVOKE ALL ON ALL TABLES IN SCHEMA public FROM {user}; REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM {user}; REVOKE ALL ON SCHEMA public FROM {user}; REVOKE ALL ON DATABASE {target} FROM {user};")
        sql(row,db,"BEGIN; "+statements+" COMMIT;",False)
    else:
        user=literal(account)+"@'%'"
        grants="SELECT" if action=="reader" else "SELECT,INSERT,UPDATE,DELETE"
        # Escape wildcard underscores in database-level MySQL grants.
        target=target.replace("_","\\_")
        sql(row,db,(f"CREATE USER {user} IDENTIFIED BY '{password}'; GRANT {grants} ON {target}.* TO {user};"
                         if creating else f"REVOKE ALL ON {target}.* FROM {user};"),False)
    return {"password":password}


MONGO = """
const a=JSON.parse(require('fs').readFileSync(0,'utf8'));
const admin=db.getSiblingDB('admin');
if(process.env.MONGO_INITDB_ROOT_USERNAME){
  admin.auth(process.env.MONGO_INITDB_ROOT_USERNAME,process.env.MONGO_INITDB_ROOT_PASSWORD);
}
const d=db.getSiblingDB(a.database), c=d.getCollection(a.collection);
let result=[];
switch(a.action){
 case 'databases':result=admin.runCommand({listDatabases:1}).databases.map(v=>({name:v.name,bytes:v.sizeOnDisk}));break;
 case 'tables':result=d.getCollectionNames().slice(0,500).map(name=>{const s=d.runCommand({collStats:name});return {name,bytes:s.storageSize,rows:s.count}});break;
 case 'users':result=d.getUsers().users.map(r=>({name:r.user,role:r.roles.map(k=>k.role).join(', ')}));break;
 case 'connections':case 'slow':result=admin.aggregate([{$currentOp:{idleConnections:a.action==='connections',allUsers:true}},{$match:a.action==='slow'?{secs_running:{$gte:1}}:{}},{$project:{_id:0,op:1,ns:1,secs_running:1,active:1}},{$limit:200}]).toArray();break;
 case 'browse':result=c.find({}).skip(a.offset).limit(100).toArray();break;
 case 'create':d.createCollection('data');break;
 case 'drop':d.dropDatabase();break;
 case 'import':c.insertMany(a.rows,{ordered:true});break;
 case 'reader':case 'writer':d.createUser({user:a.account,pwd:a.password,roles:[a.action==='writer'?'readWrite':'read']});break;
 case 'revoke':d.dropUser(a.account);break;
 default:throw Error();
}
print(JSON.stringify(result))
"""


def mongo(row,a):
    action=a["action"]
    body=dict(action=action,database=database(a["db"]) if action not in ('databases','connections','slow') else "test",
              collection=table(a["table"]) if action in ('browse','import') else 'data',offset=a.get("offset",0))
    require(type(body['offset'])==int and 0<=body['offset']<=1000000)
    if action=="import":body["rows"]=records(a)
    if action in ('reader','writer','revoke'):
        body["account"]=name(a["account"])
        require(body["account"].startswith("zt_"),"Choose a dedicated zt_ account.")
        if action!="revoke":body["password"]=secrets.token_urlsafe(27)
    if action=="create":
        require(not any(v["name"]==body["database"] for v in mongo(row,{"action":"databases"})[0]),"Database already exists.")
    result=client(row,['mongosh','--norc','--quiet','--eval',MONGO],json.dumps(body))
    return json.loads(result.splitlines()[-1]),dict(password=body.get("password"))


def redis(row,a):
    action=a["action"]
    db=str(a.get("db") or "0")
    require(re.fullmatch(r"(?:[0-9]|1[0-5])",db),"Choose Redis database 0–15.")
    def cli(*args,payload=None):
        cmd=['sh','-ec','if [ -n "${REDIS_PASSWORD:-}" ]; then export REDISCLI_AUTH="$REDIS_PASSWORD"; fi; exec redis-cli -e --json "$@"',
             'client','-n',db,*(['-x'] if payload is not None else []),*args]
        raw=client(row,cmd,payload or b"")
        return raw if args[0] in ("INFO","CLIENT") else json.loads(raw)
    if action=="databases":
        info=cli("INFO","keyspace")
        counts=dict(re.findall(r"db(\d+):keys=(\d+)",info))
        return [dict(name=str(n),keys=counts.get(str(n),'0')) for n in range(16)],{}
    if action=="tables":
        cursor=str(a.get("offset",0))
        require(re.fullmatch(r"[0-9]{1,21}",cursor))
        nxt,keys=cli("SCAN",cursor,"COUNT","100")
        return [{"name":k} for k in keys],{"next":str(nxt)}
    if action=="browse":
        key=a["table"]
        require(type(key)==str and len(key)<=512 and "\0" not in key)
        kind=cli("TYPE",key)
        value=cli("GET",key) if kind=="string" else "(non-string)"
        return [dict(key=key,type=kind,value=value,bytes=cli("MEMORY","USAGE",key),ttl=cli("TTL",key))],{}
    if action=="users":return [dict(name=k) for k in cli("ACL","USERS")],{}
    if action=="slow":
        return [dict(time=x[1],microseconds=x[2]) for x in cli("SLOWLOG","GET","100")],{}
    if action=="connections":
        return [{k:v for k,v in re.findall(r"(\w+)=([^\s]*)",line) if k in {"id","age","idle","db","cmd"}}
                for line in cli("CLIENT","LIST").splitlines()[:200]],{}
    if action=="import":
        entry=records(a)
        require(len(entry)==1 and isinstance(entry[0].get('value'),str),"Use one JSON string record with a key and value.")
        key=entry[0].get("key")
        require(isinstance(key,str) and 0<len(key)<=512 and '\0' not in key)
        require(cli("SETNX",key,payload=entry[0]["value"].encode())==1,"Key already exists.")
        return [],{}
    account=name(a["account"])
    require(account.startswith("zt_"),"Choose a dedicated zt_ account.")
    if action=="revoke":
        cli("ACL","DELUSER",account)
        return [],{}
    require(action in ("reader","writer") and account not in cli("ACL","USERS"),"Account already exists.")
    password=secrets.token_urlsafe(27)
    permissions=['+get','+mget','+exists','+ttl','+ping']
    if action=='writer':permissions+=['+set','+del','+mset']
    cli("ACL","SETUSER",account,"reset","on","~"+account+":*",*permissions,payload=(">"+password).encode())
    return [],dict(password=password)


def native_backup(row,a):
    kind=row['kind']
    db=name(a["db"])
    require(db.lower() not in SYSTEM - ({"postgres"} if kind=="postgres" else set()))
    t=table(a["table"])
    payload=b''
    if kind=='postgres':
        cmd=['sh','-ec','export PGPASSWORD="${POSTGRES_PASSWORD:-}"; exec pg_dump -Fc --no-owner --no-acl -U "${POSTGRES_USER:-postgres}" -d "$1" -t "$2"',
             'backup',db,'public."'+t+'"']
    elif kind in ('mariadb','mysql'):
        tool='mysqldump' if kind=='mysql' else 'mariadb-dump'
        cmd=['sh','-ec','export MYSQL_PWD="${MARIADB_ROOT_PASSWORD:-${MYSQL_ROOT_PASSWORD:-}}"; exec '+tool+' --no-defaults --skip-triggers --single-transaction --quick -uroot "$1" "$2"','backup',db,t]
    elif kind=='mongo':
        env=rec.api("containers/"+row['id']+"/json")["Config"]["Env"]
        variables=dict(s.split('=',1) for s in env if '=' in s)
        cmd=['mongodump','--archive','--db='+db,'--collection='+t]
        user=variables.get('MONGO_INITDB_ROOT_USERNAME')
        if user:
            cmd+=['--authenticationDatabase=admin','--username='+user,'--config=/dev/stdin']
            payload=json.dumps({"password":variables.get('MONGO_INITDB_ROOT_PASSWORD','')}).encode()
    else:raise Problem("Use JSON export for Redis.")
    root=rec.STORE/"table-dumps"
    rec.private_dir(rec.STORE)
    rec.private_dir(root)
    uid=secrets.token_hex(16)
    file="table"+(".archive" if kind=="mongo" else ".dump" if kind=="postgres" else ".sql")
    with tempfile.TemporaryDirectory(dir=root) as temp:
        path=Path(temp)/file
        with backup.private_file(path) as output:client(row,cmd,payload,file=output)
        require(path.stat().st_size,"Empty result. Check the table name.")
        info=dict(uid=uid,container=row["id"],db=db,table=t,file=file,time=int(time.time()),size=path.stat().st_size,sha256=rec.checksum(path))
        rec.write(Path(temp)/"receipt.json",rec.encode(dict(info,signature=rec.signature(info))))
        backup.publish(Path(temp),root/uid)
    return dict(message="Private "+kind+" backup saved.",uid=uid,path="/srv/zentauri/"+str((root/uid/file).relative_to(rec.ROOT)),size=info["size"])


def receipt(uid):
    require(re.fullmatch(r"[a-f0-9]{32}",uid))
    root=backup.directory(rec.STORE/"table-dumps"/uid)
    info=json.loads(rec.read(root/"receipt.json"))
    mac=info.pop("signature")
    require(info["uid"]==uid and hmac.compare_digest(mac,rec.signature(info)))
    return root,info


def dumps(row):
    root=rec.STORE/"table-dumps"
    if not root.exists():return []
    result=[]
    for path in backup.directory(root).iterdir():
        if not re.fullmatch(r"[a-f0-9]{32}",path.name):continue
        try:
            _,info=receipt(path.name)
            if info["container"]==row["id"]:result.append(info)
        except (Problem,OSError,ValueError,TypeError,KeyError):continue
    return sorted(result,key=lambda r:-r["time"])


def restore_table(row,a):
    root,info=receipt(a["uid"])
    require(info["container"]==row["id"],"This table dump belongs to a different container.")
    target=database(a["db"])
    require(target.lower()!=info["db"].lower() and a.get("newDatabase")==target,"Confirm a different, new database name.")
    kind=row["kind"]
    path=root/info["file"]
    require(rec.checksum(path)==info["sha256"])
    if kind=='postgres':
        cmd=['sh','-ec','export PGPASSWORD="${POSTGRES_PASSWORD:-}"; exec pg_restore --no-owner --no-acl --exit-on-error --single-transaction -U "${POSTGRES_USER:-postgres}" -d "$1"','restore',target]
    elif kind in ('mysql','mariadb'):
        cmd=['sh','-ec','export MYSQL_PWD="${MARIADB_ROOT_PASSWORD:-${MYSQL_ROOT_PASSWORD:-}}"; exec '+kind+' --no-defaults --batch --binary-mode --local-infile=0 -uroot "$1"','restore',target]
    elif kind=='mongo':
        # Deliver the JSON password configuration on its own descriptor. Archive goes on stdin.
        cmd=["mongorestore","--archive","--stopOnError","--nsFrom="+info['db']+"."+info['table'],"--nsTo="+target+"."+info['table']]
        if any(s.startswith("MONGO_INITDB_ROOT_USERNAME=") for s in rec.api("containers/"+row['id']+"/json")["Config"]["Env"]):
            cmd=['sh','-ec',r"""config=$(mongosh --nodb --norc --quiet --eval 'print(JSON.stringify({password:process.env.MONGO_INITDB_ROOT_PASSWORD}))')
exec "$@" --username="$MONGO_INITDB_ROOT_USERNAME" --authenticationDatabase=admin --config=/dev/fd/3 3<<ZENTAURI_CONFIG
$config
ZENTAURI_CONFIG""",'restore',*cmd]
    else:raise Problem("Unsupported engine.")
    if kind=="mongo":mongo(row,dict(action="create",db=target))
    else:sql_manage(row,dict(action="create",db=target))
    with backup.regular_file(path) as src:
        p=subprocess.run([*rec.DOCKER,'exec','-i',row["id"],*cmd],env=rec.ENV,
                    stdin=src,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=500)
    require(not p.returncode,"Restore failed. Inspect the new database for partial data or missing dependencies.")
    return dict(rows=[],message="Recovered "+info["table"]+" into "+target+".")


def insert_statement(query):
    pattern=(r"INSERT\s+INTO\s+("+IDENT+r")\s*\(("+IDENT+r"(?:\s*,\s*"+IDENT+r")*)\)\s+VALUES\s*\(([^()\n]+)\)\s*;?")
    match=re.fullmatch(pattern,query.strip(),re.ASCII|re.I)
    require(match,"Use INSERT INTO table (column) VALUES ('value'). Only simple text and integers are accepted.")
    source,fields,values=match.groups()
    keys=[name(k.strip()) for k in fields.split(",")]
    items=[]
    for value in values.split(","):
        v=value.strip()
        require(re.fullmatch(r"'[^'\\]*'|-?[0-9]{1,20}",v),"Use simple literals without quotes, commas or escapes.")
        items.append(v[1:-1] if v.startswith("'") else int(v))
    require(len(items)==len(set(keys))==len(keys),"Supply one value per unique field.")
    return dict(action="import",table=table(source),rows=[dict(zip(keys,items))])



def run(op,a):
    if op=='data6.list':return dict(databases=available())
    if op not in ('data6.query','data6.manage','data6.tableBackup'):
        import data6_migration
        return data6_migration.run(op,a)
    row=target(a)
    if op=='data6.tableBackup':return native_backup(row,a)
    action=a["action"]
    write=op=="data6.manage"
    if write:
        require(action in ('reader','writer','revoke','drop','create','import','restore','insert') and a.get('confirm')==row['name']
                and a.get('readOnly') is False,"Disable read-only and type the exact container name.")
        if action=='restore':return restore_table(row,a)
        if action=='insert':
            require(row['kind'] in ('postgres','mysql','mariadb'))
            a=dict(a,**insert_statement(a['sql']))
        if action=='drop':require(a.get('drop')==a['db'],"Type the database name as well.")
    else:
        if action=='dumps':return dict(rows=dumps(row))
        require(action in ('databases','tables','browse','select','connections','slow','users','columns'),"Unknown inspection.")
    if row["kind"] in ('redis','mongo'):
        rows,extra=(redis if row["kind"]=="redis" else mongo)(row,a)
    elif write:
        rows,extra=[],sql_manage(row,a)
    else:
        rows,extra=sql_read(row,a),{}
    return dict(rows=rows,**extra,message="Change completed." if write else "")


if __name__=="__main__":
    os.umask(0o077)
    try:
        # Existing recovery utilities can report progress to stdout.
        from contextlib import redirect_stdout
        with redirect_stdout(io.StringIO()):
            data=run(sys.argv[1],json.load(sys.stdin))
        print(json.dumps(data,allow_nan=False))
    except Problem as e:print(json.dumps(dict(error=str(e))))
    except Exception:print(json.dumps(dict(error="Operation failed. Check resources, free space and client support.")))
