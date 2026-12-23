#!/usr/bin/env python3
"""Relay Ethernet frames between the tap device labtap0 and two UDP ports on localhost.
tap -> 127.0.0.1:47001 (the test reads), 127.0.0.1:47002 -> tap (the test writes).
Ends by itself when the program that started it ends. Used by lan.mjs."""
import fcntl, os, select, socket, struct
TUNSETIFF, IFF_TAP, IFF_NO_PI = 0x400454ca, 0x0002, 0x1000
tap = os.open("/dev/net/tun", os.O_RDWR)
fcntl.ioctl(tap, TUNSETIFF, struct.pack("16sH", b"labtap0", IFF_TAP | IFF_NO_PI))
os.system("ip link set labtap0 up")
out = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
inn = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); inn.bind(("127.0.0.1", 47002))
print("relay ready", flush=True)
parent = os.getppid()
while True:
    ready, _, _ = select.select([tap, inn], [], [], 1.0)
    if os.getppid() != parent: break            # the test that started this relay is gone
    if tap in ready: out.sendto(os.read(tap, 2048), ("127.0.0.1", 47001))
    if inn in ready: os.write(tap, inn.recv(2048))
