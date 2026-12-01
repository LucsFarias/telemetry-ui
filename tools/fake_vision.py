#!/usr/bin/env python3
"""
fake_vision.py
Standalone SSL-Vision emitter for exercising telemetry-ui's field view without a
real vision setup. Sends SSL_WrapperPacket (SSL_DetectionFrame + occasional
SSL_GeometryData) on the SSL multicast group 224.5.23.2:10006.

Requires: `python3 -m pip install protobuf` (only for this test script).
The .proto files it consumes live in proto/vision/ and are compiled
on the fly with `protoc --python_out=...` at first run, or with a small local
compilation via `grpcio-tools` if available; if neither is available it falls
back to a hand-written minimal wire encoder for just the fields we need.

To keep the script self-contained and dependency-light we go with the last
option: encode a small, valid SSL_WrapperPacket by hand.
"""

import argparse
import math
import random
import socket
import struct
import sys
import time


# --- minimal proto3/proto2 wire encoder --------------------------------------
# Only what we need: varint, fixed32 (float), length-delimited (nested/string).

def _varint(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def tag(field_no: int, wire_type: int) -> bytes:
    return _varint((field_no << 3) | wire_type)


def encode_float(field_no: int, value: float) -> bytes:
    return tag(field_no, 5) + struct.pack("<f", value)


def encode_double(field_no: int, value: float) -> bytes:
    return tag(field_no, 1) + struct.pack("<d", value)


def encode_uint32(field_no: int, value: int) -> bytes:
    return tag(field_no, 0) + _varint(value)


def encode_int32(field_no: int, value: int) -> bytes:
    return tag(field_no, 0) + _varint(value & 0xFFFFFFFFFFFFFFFF if value >= 0 else value)


def encode_len(field_no: int, payload: bytes) -> bytes:
    return tag(field_no, 2) + _varint(len(payload)) + payload


# --- SSL messages -----------------------------------------------------------

def encode_ball(x: float, y: float, confidence: float = 1.0) -> bytes:
    # SSL_DetectionBall: confidence=1 (f), x=3 (f), y=4 (f), pixel_x=6 (f), pixel_y=7 (f)
    return (
        encode_float(1, confidence)
        + encode_float(3, x)
        + encode_float(4, y)
        + encode_float(6, 0.0)
        + encode_float(7, 0.0)
    )


def encode_robot(robot_id: int, x: float, y: float, orientation: float) -> bytes:
    # SSL_DetectionRobot: confidence=1, robot_id=2 (u32), x=3, y=4, orientation=5,
    #                      pixel_x=6, pixel_y=7
    return (
        encode_float(1, 1.0)
        + encode_uint32(2, robot_id)
        + encode_float(3, x)
        + encode_float(4, y)
        + encode_float(5, orientation)
        + encode_float(6, 0.0)
        + encode_float(7, 0.0)
    )


def encode_detection(frame_no: int, camera_id: int,
                     balls, robots_blue, robots_yellow) -> bytes:
    now = time.time()
    body = (
        encode_uint32(1, frame_no)
        + encode_double(2, now)
        + encode_double(3, now)
        + encode_uint32(4, camera_id)
    )
    for b in balls:
        body += encode_len(5, b)
    for r in robots_yellow:
        body += encode_len(6, r)
    for r in robots_blue:
        body += encode_len(7, r)
    return body


def encode_field_size(length_mm: int, width_mm: int) -> bytes:
    # SSL_GeometryFieldSize: minimal required set (field_length=1, field_width=2,
    # goal_width=3, goal_depth=4, boundary_width=5) plus optional sizing that our
    # renderer uses (penalty_area_depth=8, penalty_area_width=9,
    # center_circle_radius=10, ball_radius=14, line_thickness=11).
    return (
        encode_int32(1, length_mm)
        + encode_int32(2, width_mm)
        + encode_int32(3, 1000)
        + encode_int32(4, 180)
        + encode_int32(5, 300)
        + encode_int32(8, 1000)
        + encode_int32(9, 2000)
        + encode_int32(10, 500)
        + encode_int32(11, 10)
        + encode_float(14, 21.5)
    )


def encode_geometry(field_size_bytes: bytes) -> bytes:
    # SSL_GeometryData: field=1
    return encode_len(1, field_size_bytes)


def encode_wrapper(detection_bytes: bytes | None, geometry_bytes: bytes | None) -> bytes:
    # SSL_WrapperPacket: detection=1, geometry=2
    out = b""
    if detection_bytes is not None:
        out += encode_len(1, detection_bytes)
    if geometry_bytes is not None:
        out += encode_len(2, geometry_bytes)
    return out


# --- movement simulator -----------------------------------------------------

class RobotMotion:
    def __init__(self, robot_id: int, team: str, index: int, count: int):
        self.robot_id = robot_id
        self.team = team
        self.angle = (index / max(count, 1)) * 2 * math.pi
        self.radius = 1500 + 400 * (index % 3)
        self.speed = 0.4 + 0.05 * index  # rad/s around center

    def sample(self, t: float):
        a = self.angle + self.speed * t
        side = 1.0 if self.team == "blue" else -1.0
        x = side * self.radius * math.cos(a) - side * 500
        y = self.radius * math.sin(a) * 0.6
        orient = a + math.pi / 2
        return x, y, orient


def main() -> int:
    p = argparse.ArgumentParser(description="Fake SSL-Vision emitter")
    p.add_argument("--group", default="224.5.23.2")
    p.add_argument("--port", type=int, default=10006)
    p.add_argument("--hz", type=float, default=30.0)
    p.add_argument("--robots", type=int, default=6, help="robots per team")
    p.add_argument("--field-length", type=int, default=9000)
    p.add_argument("--field-width", type=int, default=6000)
    args = p.parse_args()

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)

    blues = [RobotMotion(i, "blue", i, args.robots) for i in range(args.robots)]
    yells = [RobotMotion(i, "yellow", i, args.robots) for i in range(args.robots)]

    print(f"Fake SSL-Vision  ->  {args.group}:{args.port}  {args.hz:.0f} Hz, "
          f"{args.robots} robots/team, field {args.field_length}x{args.field_width}")

    frame = 0
    t0 = time.time()
    period = 1.0 / max(args.hz, 1.0)
    try:
        while True:
            t = time.time() - t0
            frame += 1

            balls = [encode_ball(600 * math.cos(t * 0.5), 400 * math.sin(t * 0.5))]

            rb = [encode_robot(r.robot_id, *r.sample(t)) for r in blues]
            ry = [encode_robot(r.robot_id, *r.sample(t)) for r in yells]

            det = encode_detection(frame, 0, balls, rb, ry)

            # send geometry every ~2s
            geo_bytes = None
            if frame % max(int(args.hz * 2), 1) == 1:
                geo_bytes = encode_geometry(encode_field_size(args.field_length, args.field_width))

            pkt = encode_wrapper(det, geo_bytes)
            sock.sendto(pkt, (args.group, args.port))

            if frame % 100 == 0:
                print(f"  frame {frame}  packet {len(pkt)}B", end="\r", flush=True)
            time.sleep(period)
    except KeyboardInterrupt:
        print("\nStopped.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
