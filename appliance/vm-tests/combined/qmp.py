# QEMU's monitor of one of the combined host's guests, for the test: send one command, print its "return" as JSON.
# Usage (as root on the host):
#   qmp.py <guest> <command> ['<arguments as JSON>']
import json, socket, sys

guest, command = sys.argv[1], sys.argv[2]
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.settimeout(15)
s.connect(f"/run/whombat-combined/{guest}/qmp.sock")
f = s.makefile("rw")
f.readline()  # QEMU's greeting
for doc in ({"execute": "qmp_capabilities"}, {"execute": command, "arguments": json.loads(sys.argv[3]) if len(sys.argv) > 3 else {}}):
    f.write(json.dumps(doc) + "\n")
    f.flush()
    while True:
        reply = json.loads(f.readline())
        # Events arrive in between; the reply is the next line without one.
        if "event" not in reply:
            break
    if "error" in reply:
        raise SystemExit(f"qmp: {reply['error']}")
print(json.dumps(reply.get("return")))
