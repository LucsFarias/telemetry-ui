"""Compiles proto/SSLMessage.proto on the fly (pip install -r tools/requirements.txt)."""
import sys
import tempfile
from pathlib import Path

from grpc_tools import protoc

PROTO_DIR = Path(__file__).resolve().parent.parent / "proto"
_out = tempfile.TemporaryDirectory(prefix="ssl-proto-", ignore_cleanup_errors=True)
if protoc.main(["protoc", f"-I{PROTO_DIR}", f"--python_out={_out.name}", str(PROTO_DIR / "SSLMessage.proto")]) != 0:
    raise SystemExit("could not compile proto/SSLMessage.proto")
sys.path.insert(0, _out.name)
import SSLMessage_pb2  # noqa: E402,F401
