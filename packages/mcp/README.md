# Funded Beyond MCP server

Lets an AI assistant (Claude Desktop, Claude Code, or any other MCP client) answer questions from
the API: “How did my campaigns do last week?”, “Which partners joined this month?”. It only reads.

1. Make a key under **API** in the portal or the back office. Give it only the read scopes the
   assistant needs; the assistant sees exactly the tools those scopes allow. What it reads goes to
   the company that runs the assistant, so think about personal data (partners’ names and emails)
   before you add a scope.
2. Build it: `pnpm --filter @fb/mcp build` makes `dist/server.mjs`, one file that needs only
   Node 20.
3. Add it to the assistant’s MCP settings:

```json
{
  "mcpServers": {
    "funded-beyond": {
      "command": "node",
      "args": ["/path/to/server.mjs"],
      "env": {
        "FB_API_URL": "https://partners.example.com",
        "FB_API_KEY": "fbk_…"
      }
    }
  }
}
```

Changes to the key (paused, revoked, fewer rights) count at once; a new scope shows after the
assistant restarts the server.
