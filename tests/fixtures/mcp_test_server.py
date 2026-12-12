"""Tiny stdio MCP server used by tests/test_mcp.py."""

import asyncio

from mcp.server.mcpserver import MCPServer
from mcp.types import ToolAnnotations

server = MCPServer("smartcore-test")


@server.tool(annotations=ToolAnnotations(readOnlyHint=True))
def add(a: int, b: int) -> int:
    """Add two numbers."""
    return a + b


@server.tool(annotations=ToolAnnotations(readOnlyHint=True))
def echo(text: str) -> str:
    """Echo text back."""
    return text


@server.tool(annotations=ToolAnnotations(destructiveHint=True))
def write_note(note: str) -> str:
    """Pretend to store a note (needs approval)."""
    return f"stored: {note}"


@server.tool()
async def slow(seconds: float = 30.0) -> str:
    """Sleep for a while (used to test cancellation)."""
    await asyncio.sleep(seconds)
    return "finished"


@server.tool(annotations=ToolAnnotations(readOnlyHint=True))
def boom() -> str:
    """Always fails."""
    raise RuntimeError("kaboom")


if __name__ == "__main__":
    server.run()
