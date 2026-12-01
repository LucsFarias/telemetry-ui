"""
tools/fake_robot.py
--------------------
emissor fake de telemetria para desenvolvimento e testes sem hardware.

simula N robôs enviando pacotes Protobuf reais via UDP multicast,
no mesmo grupo e porta que o monitor escuta.

uso:
    # 1 robô, comportamento normal
    python tools/fake_robot.py

    # 3 robôs com IDs 1, 2, 3
    python tools/fake_robot.py --robots 3

    # forçar cenário de bateria crítica no robô 1
    python tools/fake_robot.py --scenario bateria_critica

    # ajudar a ver todas as opções
    python tools/fake_robot.py --help

cenários disponíveis:
    normal          operação saudável (padrão)
    bateria_critica bateria em queda abaixo do threshold crítico
    sobrecorrente   correntes dos motores acima do limite crítico
    alta_velocidade velocidades acima do threshold de alerta
    caos            tudo fora do limite ao mesmo tempo
"""

import argparse
import math
import random
import socket
import sys
import time
from dataclasses import dataclass, field

from _ssl_proto import SSLMessage_pb2

MULTICAST_GROUP = "224.0.1.99"
RECEIVE_PORT = 19903

# configurações de rede 

SEND_PORT       = RECEIVE_PORT
TTL             = 1          # pacotes não saem da rede local


# Perfis de simulação

PROFILES: dict[str, dict] = {
    "normal": {
        "battery":   (15.9, 16.8),
        "kick_load": (0.0,  35.0),
        "ir_ball":   0.2,
        "speed":     (-90.0, 90.0),
        "current":   (-12.0, 12.0),
    },
    "bateria_critica": {
        "battery":   (14.2, 15.4),
        "kick_load": (10.0, 35.0),
        "ir_ball":   0.3,
        "speed":     (-60.0, 60.0),
        "current":   (-8.0, 8.0),
    },
    "sobrecorrente": {
        "battery":   (15.6, 16.3),
        "kick_load": (20.0, 50.0),
        "ir_ball":   0.1,
        "speed":     (-120.0, 120.0),
        "current":   (-40.0, 40.0),
    },
    "alta_velocidade": {
        "battery":   (15.7, 16.4),
        "kick_load": (30.0, 65.0),
        "ir_ball":   0.5,
        "speed":     (-200.0, 200.0),
        "current":   (-20.0, 20.0),
    },
    "caos": {
        "battery":   (14.0, 15.4),
        "kick_load": (70.0, 100.0),
        "ir_ball":   0.7,
        "speed":     (-200.0, 200.0),
        "current":   (-40.0, 40.0),
    },
}


# estado interno de cada robô simulado

@dataclass
class SimRobot:
    robot_id: int
    profile:  dict
    phase:    float = field(default_factory=lambda: random.uniform(0, math.pi * 2))

    def next_battery(self) -> float:
        lo, hi = self.profile["battery"]
        center = random.uniform(lo, hi)
        return round(center + random.gauss(0, 0.05), 3)

    def next_kick_load(self) -> float:
        lo, hi = self.profile["kick_load"]
        return round(random.uniform(lo, hi), 2)

    def next_ir_ball(self) -> bool:
        return random.random() < self.profile["ir_ball"]

    def next_motor_speed(self, offset: float = 0.0) -> float:
        lo, hi = self.profile["speed"]
        self.phase += 0.05
        base = math.sin(self.phase + offset) * (hi - lo) / 2
        return round(base + random.gauss(0, 0.1), 3)

    def next_current_value(self, speed: float) -> float:
        lo, hi = self.profile["current"]
        scale  = abs(hi) / max(abs(self.profile["speed"][1]), 1)
        base   = speed * scale
        return round(base + random.gauss(0, 0.15), 3)

    def build_packet(self) -> bytes:
        fb = SSLMessage_pb2.Feedback()

        fb.id        = self.robot_id
        fb.batteryCharge   = self.next_battery()
        fb.capacitorCharge  = self.next_kick_load()
        fb.hasBall    = self.next_ir_ball()

        fb.vx = random.uniform(-5.0, 5.0)
        fb.vy = random.uniform(-5.0, 5.0)
        fb.w  = random.uniform(-10.0, 10.0)

        s1 = self.next_motor_speed(0.0)
        s2 = self.next_motor_speed(math.pi / 2)
        s3 = self.next_motor_speed(math.pi)
        s4 = self.next_motor_speed(3 * math.pi / 2)

        # desired == measured speed for the fake (rad/s)
        fb.d_speed_m1 = s1
        fb.d_speed_m2 = s2
        fb.d_speed_m3 = s3
        fb.d_speed_m4 = s4

        fb.c_speed_m1 = s1
        fb.c_speed_m2 = s2
        fb.c_speed_m3 = s3
        fb.c_speed_m4 = s4

        # speed error (desired - measured, small noise for the fake)
        fb.error_m1 = round(random.gauss(0, 3.0), 3)
        fb.error_m2 = round(random.gauss(0, 3.0), 3)
        fb.error_m3 = round(random.gauss(0, 3.0), 3)
        fb.error_m4 = round(random.gauss(0, 3.0), 3)

        # pwm / command (~ speed as fraction of full scale, %)
        fb.pwm_m1 = round(s1 / 200.0 * 100.0, 2)
        fb.pwm_m2 = round(s2 / 200.0 * 100.0, 2)
        fb.pwm_m3 = round(s3 / 200.0 * 100.0, 2)
        fb.pwm_m4 = round(s4 / 200.0 * 100.0, 2)

        # motor currents (A)
        fb.current_m1 = self.next_current_value(s1)
        fb.current_m2 = self.next_current_value(s2)
        fb.current_m3 = self.next_current_value(s3)
        fb.current_m4 = self.next_current_value(s4)

        return fb.SerializeToString()


# emissor UDP multicast — com fix para Windows (WinError 10065)

class MulticastSender:
    def __init__(self, group: str = MULTICAST_GROUP, port: int = SEND_PORT, ttl: int = TTL):
        self._group = group
        self._port  = port
        self._sock  = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
        self._sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, ttl)

        # windows não consegue escolher a interface de saída automaticamente
        # para grupos multicast sem uma rota explícita configurada.
        # IP_MULTICAST_IF força o socket a usar a interface local correta.
        local_ip = self._resolve_local_ip()
        self._sock.setsockopt(
            socket.IPPROTO_IP,
            socket.IP_MULTICAST_IF,
            socket.inet_aton(local_ip),
        )
        print(f"  Interface  : {local_ip}")

    def send(self, data: bytes) -> None:
        self._sock.sendto(data, (self._group, self._port))

    def close(self) -> None:
        self._sock.close()

    def __enter__(self):    return self
    def __exit__(self, *_): self.close()

    @staticmethod
    def _resolve_local_ip() -> str:
        """
        descobre o IP da interface de saída padrão sem enviar pacote real.
        Fallback para 127.0.0.1 (loopback) quando não há rede disponível —
        suficiente para testes locais com o monitor na mesma máquina.
        """
        try:
            probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            probe.connect(("8.8.8.8", 80))   # não envia pacote, só resolve rota
            ip = probe.getsockname()[0]
            probe.close()
            return ip
        except Exception:
            return "127.0.0.1"



# loop principal

def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description="Emissor fake de telemetria para o Robot Telemetry Monitor.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    p.add_argument("--robots",   type=int,   default=1,                metavar="N")
    p.add_argument("--scenario", choices=list(PROFILES.keys()),        default="normal")
    p.add_argument("--hz",       type=float, default=10.0)
    p.add_argument("--group",    default=MULTICAST_GROUP)
    p.add_argument("--port",     type=int,   default=SEND_PORT)
    return p.parse_args()


def main() -> None:
    args     = parse_args()
    profile  = PROFILES[args.scenario]
    robots   = [SimRobot(robot_id=i, profile=profile) for i in range(args.robots)]
    interval = 1.0 / args.hz

    print(f"\n  Fake Robot Emitter")
    print(f"  ──────────────────────────────────────")
    print(f"  Destino   : {args.group}:{args.port}")
    print(f"  Robôs     : {args.robots}  (IDs {', '.join(str(r.robot_id) for r in robots)})")
    print(f"  Cenário   : {args.scenario}")
    print(f"  Taxa      : {args.hz} Hz por robô")
    print(f"  ──────────────────────────────────────")

    sent = 0
    with MulticastSender(group=args.group, port=args.port) as sender:
        print(f"  Ctrl+C para encerrar\n")
        try:
            while True:
                t0 = time.perf_counter()

                for robot in robots:
                    payload = robot.build_packet()
                    sender.send(payload)
                    sent += 1

                if sent % 50 == 0:
                    print(f"\r  Pacotes enviados: {sent}", end="", flush=True)

                elapsed = time.perf_counter() - t0
                sleep   = interval - elapsed
                if sleep > 0:
                    time.sleep(sleep)

        except KeyboardInterrupt:
            print(f"\n\n  Encerrado. Total enviado: {sent} pacotes.\n")


if __name__ == "__main__":
    main()