#!/usr/bin/env python3
"""
fake_gc.py
Standalone SSL Game-Controller emitter for testing telemetry-ui's GC bar.
Sends `Referee` messages on the SSL GC multicast group 224.5.23.1:10003.

Dependency-light — hand-encodes a valid proto2 Referee packet with the fields
the UI needs (stage, command, blue, yellow, stage_time_left, timestamps).
"""

import argparse
import math
import socket
import struct
import sys
import time


def _varint(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def tag(field, wire):
    return _varint((field << 3) | wire)


def field_varint(f, v):
    return tag(f, 0) + _varint(v)


def field_uint64(f, v):
    return tag(f, 0) + _varint(v & 0xFFFFFFFFFFFFFFFF)


def field_sint32(f, v):
    # zigzag
    zz = (v << 1) ^ (v >> 31) if v >= 0 else (((-v) << 1) - 1)
    return tag(f, 0) + _varint(zz & 0xFFFFFFFF)


def field_string(f, s):
    b = s.encode("utf-8")
    return tag(f, 2) + _varint(len(b)) + b


def field_len(f, payload):
    return tag(f, 2) + _varint(len(payload)) + payload


def encode_teaminfo(name, score, red=0, yellow=0, timeouts=4, timeout_time=0, goalkeeper=0):
    # TeamInfo: name=1, score=2, red_cards=3, yellow_cards=5, timeouts=6,
    #           timeout_time=7, goalkeeper=8
    return (
        field_string(1, name)
        + field_varint(2, score)
        + field_varint(3, red)
        + field_varint(5, yellow)
        + field_varint(6, timeouts)
        + field_varint(7, timeout_time)
        + field_varint(8, goalkeeper)
    )


def encode_referee(stage, command, blue_bytes, yellow_bytes,
                   stage_time_left_us, cmd_counter, packet_ts_us, cmd_ts_us):
    # Referee: packet_timestamp=1, stage=2, stage_time_left=3, command=4,
    #          command_counter=5, command_timestamp=6, yellow=7, blue=8
    return (
        field_uint64(1, packet_ts_us)
        + field_varint(2, stage)
        + field_sint32(3, stage_time_left_us)
        + field_varint(4, command)
        + field_varint(5, cmd_counter)
        + field_uint64(6, cmd_ts_us)
        + field_len(7, yellow_bytes)
        + field_len(8, blue_bytes)
    )


# enum values (order = definition order in proto)
STAGE_NORMAL_FIRST_HALF_PRE = 0
STAGE_NORMAL_FIRST_HALF     = 1
CMD_HALT           = 0
CMD_STOP           = 1
CMD_NORMAL_START   = 2
CMD_FORCE_START    = 3
CMD_PREP_KO_YELLOW = 4
CMD_PREP_KO_BLUE   = 5
CMD_DIRECT_YELLOW  = 8
CMD_DIRECT_BLUE    = 9

CYCLE = [
    (STAGE_NORMAL_FIRST_HALF, CMD_HALT,          8),
    (STAGE_NORMAL_FIRST_HALF, CMD_STOP,          8),
    (STAGE_NORMAL_FIRST_HALF, CMD_PREP_KO_BLUE,  6),
    (STAGE_NORMAL_FIRST_HALF, CMD_NORMAL_START, 20),
    (STAGE_NORMAL_FIRST_HALF, CMD_STOP,          6),
    (STAGE_NORMAL_FIRST_HALF, CMD_DIRECT_YELLOW,10),
    (STAGE_NORMAL_FIRST_HALF, CMD_FORCE_START,  15),
]


def get_wifi_interface_ip():
    tmp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        tmp.connect(("8.8.8.8", 80))
        ip = tmp.getsockname()[0]
    except Exception:
        ip = "127.0.0.1"
    finally:
        tmp.close()
    return ip


def main():
    p = argparse.ArgumentParser(description="Fake SSL Game-Controller emitter")
    p.add_argument("--group", default="224.5.23.1")
    p.add_argument("--port", type=int, default=10003)
    p.add_argument("--hz", type=float, default=2.0, help="referee packet rate (real GC is ~1-2 Hz)")
    args = p.parse_args()

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
    local_ip = get_wifi_interface_ip()
    if local_ip and local_ip != "127.0.0.1":
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(local_ip))

    print(f"Fake SSL Game-Controller -> {args.group}:{args.port} @ {args.hz:.1f} Hz  (iface {local_ip})")
    cmd_counter = 0
    blue_score = 0
    yellow_score = 0
    period = 1.0 / max(args.hz, 1.0)
    t0 = time.time()
    prev_key = None
    try:
        while True:
            elapsed = time.time() - t0
            # walk through CYCLE based on elapsed time
            total = sum(d for _, _, d in CYCLE)
            t_mod = elapsed % total
            acc = 0.0
            stage, command, dur = CYCLE[0]
            time_left_in_step = dur
            for st, cm, d in CYCLE:
                if t_mod < acc + d:
                    stage, command = st, cm
                    time_left_in_step = (acc + d) - t_mod
                    break
                acc += d
            key = (stage, command)
            if key != prev_key:
                cmd_counter += 1
                prev_key = key
                # occasionally bump a score on goals-ish events
                if command == CMD_FORCE_START:
                    if int(elapsed / total) % 2 == 0:
                        blue_score += 1
                    else:
                        yellow_score += 1

            now_us = int(time.time() * 1_000_000)
            blue = encode_teaminfo("Blue", blue_score)
            yell = encode_teaminfo("Yellow", yellow_score)
            pkt = encode_referee(
                stage, command, blue, yell,
                int(time_left_in_step * 1_000_000), cmd_counter, now_us, now_us - 500_000,
            )
            sock.sendto(pkt, (args.group, args.port))
            time.sleep(period)
    except KeyboardInterrupt:
        print("\nStopped.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
