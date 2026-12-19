import asyncio
import json
import socket


class ServerDiscovery(asyncio.DatagramProtocol):
    """Respond to local HonomiTV discovery requests."""

    def __init__(self, port: int):
        self.response = json.dumps({'Name': socket.gethostname(), 'Port': port}).encode('utf-8')
        self.transport: asyncio.DatagramTransport

    def connection_made(self, transport: asyncio.BaseTransport) -> None:
        self.transport = transport  # type: ignore[assignment]

    def datagram_received(self, data: bytes, addr: tuple[str, int]) -> None:
        if data == b'who is HonomiTV?':
            self.transport.sendto(self.response, addr)
