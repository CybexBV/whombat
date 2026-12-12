# The QEMU guest agent of one of the combined host's guests, for the test: run a command in the guest, ping it, or send
# any request. Usage (as root on the host):
#   qga.py <guest> ping
#   qga.py <guest> exec <shell command>      prints its output, exits with its status
#   qga.py <guest> spawn <shell command>     starts it and returns at once
#   qga.py <guest> json '<request>'          prints the reply's "return"
import base64, json, os, socket, sys, time

guest, what = sys.argv[1], sys.argv[2]
SOCK = f"/run/whombat-combined/{guest}/qga.sock"
SH = "/run/current-system/sw/bin/sh"


def connect():
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(15)
    s.connect(SOCK)
    # Resynchronise: the channel may hold half a reply from an earlier connection or boot.
    n = int(time.time() * 1000) % 1000000
    s.sendall(b"\xff" + json.dumps({"execute": "guest-sync-delimited", "arguments": {"id": n}}).encode() + b"\n")
    buf = b""
    while True:
        buf += s.recv(4096)
        if b"\xff" in buf:
            buf = buf[buf.rindex(b"\xff") + 1 :]
        for line in buf.split(b"\n"):
            try:
                if json.loads(line).get("return") == n:
                    return s
            except ValueError:
                pass


def request(s, doc):
    s.sendall(json.dumps(doc).encode() + b"\n")
    buf = b""
    while not buf.endswith(b"\n"):
        chunk = s.recv(65536)
        if not chunk:
            raise SystemExit("qga: connection closed")
        buf += chunk
    reply = json.loads(buf.decode().strip().split("\n")[-1])
    if "error" in reply:
        raise SystemExit(f"qga: {reply['error']}")
    return reply.get("return")


s = connect()
if what == "ping":
    request(s, {"execute": "guest-ping"})
elif what == "json":
    print(json.dumps(request(s, json.loads(sys.argv[3]))))
elif what in ("exec", "spawn"):
    # The guest agent's own environment has no PATH to the system's programs.
    cmd = "export PATH=/run/wrappers/bin:/run/current-system/sw/bin; " + " ".join(sys.argv[3:])
    pid = request(s, {"execute": "guest-exec", "arguments": {"path": SH, "arg": ["-c", cmd], "capture-output": what == "exec"}})["pid"]
    if what == "spawn":
        sys.exit(0)
    while True:
        st = request(s, {"execute": "guest-exec-status", "arguments": {"pid": pid}})
        if st.get("exited"):
            break
        time.sleep(0.2)
    sys.stdout.write(base64.b64decode(st.get("out-data", "")).decode(errors="replace"))
    sys.stderr.write(base64.b64decode(st.get("err-data", "")).decode(errors="replace"))
    sys.exit(st.get("exitcode", 1))
else:
    raise SystemExit(f"qga: unknown {what}")
