"""Entry shared by development Python and the frozen desktop executable."""

import argparse
import asyncio
import sys
from pathlib import Path

from home_agent import worker


def main():
    parser = argparse.ArgumentParser(description="Home Agent Python backend")
    parser.add_argument("--data-dir", type=Path)
    parser.add_argument("--mcp", action="store_true", help="Run the standalone weather MCP server")
    args = parser.parse_args()
    if args.mcp:
        from home_agent.mcp_server import run_stdio
        asyncio.run(run_stdio())
    elif args.data_dir:
        asyncio.run(worker.run(args.data_dir))
    else:
        parser.error("--data-dir or --mcp is required")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except Exception:
        # Protocol stdout and startup errors must never reveal credentials.
        print("Home Agent Python backend failed to start.", file=sys.stderr)
        sys.exit(1)
