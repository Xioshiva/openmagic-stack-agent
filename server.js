#!/usr/bin/env node
// Serves the game page together with an AI agent: node server.js claude-code
// The page sends questions to /agent. The key stays here.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect, readArguments, usage } from './agents.js'

const root = resolve(fileURLToPath(new URL('.', import.meta.url)))
const web = join(root, 'web')
const files = ['start.js', 'web.js', 'player.js', 'describe.js'].map(f => join(root, f))
const folders = ['crates/wasm/pkg', 'crates/cards/data'].map(p => join(web, 'engine', p) + sep)
/** All that the page needs: the page, and little of the engine. Nothing else in the project is served. */
const isOpen = file => files.includes(file) || folders.some(p => file.startsWith(p)) || !/^(\.|engine)/.test(relative(web, file))
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm', '.json': 'application/json', '.jsonl': 'text/plain; charset=utf-8',
}
const largest = 1_000_000

async function body(request) {
  let text = ''
  for await (const part of request.setEncoding('utf8')) {
    text += part
    if (text.length > largest) throw new Error('the question is too long')
  }
  return JSON.parse(text)
}

export function serve(agent, { port = 8000, page, ...rest } = {}) {
  const { maxAsks, stops, timeout } = rest
  const server = createServer(async (request, response) => {
    const send = (status, type, content) => response.writeHead(status, { 'content-type': type, 'x-content-type-options': 'nosniff' }).end(content)
    const json = (status, value) => send(status, 'application/json', JSON.stringify(value))
    try {
      // Other web sites must not spend the user's money. They can make a browser send
      // requests here, but only under a foreign name or with a foreign origin.
      const { host, origin } = request.headers
      const own = [`localhost:${server.address().port}`, `127.0.0.1:${server.address().port}`]
      if (!own.includes(host) || (origin && !own.some(o => origin === `http://${o}`))) return json(403, { error: 'only for this computer' })

      const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
      if (path === '/agent' && request.method === 'GET') return json(200, { agent: agent.name, options: { maxAsks, stops, timeout } })
      if (path === '/agent' && request.method === 'POST') {
        if (!request.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'send JSON' })
        const { instructions, prompt, level } = await body(request)
        // Stops when the page does not wait any more.
        const gone = new AbortController()
        response.on('close', () => gone.abort())
        try {
          return json(200, { text: await agent.ask({ instructions, prompt, level, signal: gone.signal }) })
        } catch (e) {
          if (!gone.signal.aborted) console.error(e.message)
          return json(200, { error: e.message, final: Boolean(e.final) })
        }
      }
      if (request.method !== 'GET') return json(405, { error: 'not possible here' })
      if (path === '/' && page) return send(200, types['.html'], await readFile(page))
      if (path === '/') return response.writeHead(302, { location: '/web/' }).end()
      const file = resolve(join(root, path.endsWith('/') ? `${path}index.html` : path))
      if (!isOpen(file) || file.includes(`${sep}node_modules${sep}`)) return json(404, { error: 'not here' })
      if (file === join(web, 'index.html')) return send(200, types['.html'], (await readFile(file, 'utf8')).replace('src="start.js"', 'src="../start.js"'))
      return send(200, types[extname(file)] ?? 'application/octet-stream', await readFile(file))
    } catch (e) {
      if (!response.headersSent) json(e.code === 'ENOENT' || e.code === 'EISDIR' ? 404 : 400, { error: e.message })
    }
  })
  return new Promise((done, fail) => {
    server.on('error', fail)
    // Not reachable from other computers.
    server.listen(port, '127.0.0.1', () => done(server))
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = readArguments(process.argv.slice(2), ['port', 'page'])
    const agent = await connect(options)
    const server = await serve(agent, options)
    console.log(`${agent.name} is ready. Open http://localhost:${server.address().port}/ and choose "AI agent" as the bot.`)
  } catch (e) {
    console.error(`${e.message}\n\nnode server.js [--port 8000] [--page GAME.html] [OPTIONS] AGENT\n\n${usage}`)
    process.exit(1)
  }
}
