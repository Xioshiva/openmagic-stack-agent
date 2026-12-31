// The agents that can be asked, for Node. Each entry makes an `ask` function as
// AgentPlayer wants it. To add another service, add an entry here.
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { answerSchema } from './player.js'

/** An error after which asking again is no use, such as a wrong key. */
const final = message => Object.assign(new Error(message), { final: true })

const efforts = { quick: 'low', normal: 'medium', careful: 'high' }

/** Claude through Anthropic's API. */
async function claude({ model }) {
  if (!model) throw new Error('claude needs --model NAME')
  const sdk = await import('@anthropic-ai/sdk').catch(() => {
    throw new Error('Anthropic\'s package is missing. Run "npm install" in the folder of this program')
  })
  const Anthropic = sdk.default
  let client
  try {
    client = new Anthropic()
  } catch (e) {
    throw new Error(`Claude can't be reached: ${e.message}`)
  }
  return {
    name: model,
    async ask({ instructions, prompt, level, signal }) {
      let reply
      try {
        reply = await client.messages.create({
          model,
          max_tokens: 16000,
          system: instructions,
          messages: [{ role: 'user', content: prompt }],
          thinking: { type: 'adaptive' },
          output_config: { effort: efforts[level] ?? 'medium', format: { type: 'json_schema', schema: answerSchema } },
        }, { signal })
      } catch (e) {
        // Without a status, the request never got an answer: no key, or no network.
        const { BadRequestError, AuthenticationError, PermissionDeniedError, NotFoundError } = Anthropic
        const hopeless = [BadRequestError, AuthenticationError, PermissionDeniedError, NotFoundError].some(E => e instanceof E)
        throw hopeless ? final(`Claude refuses the request: ${e.message}`) : e
      }
      // After a refusal the built-in bot decides, so no other model is needed.
      if (reply.stop_reason !== 'end_turn') throw new Error(`Claude stopped without an answer (${reply.stop_reason})`)
      return reply.content.filter(b => b.type === 'text').map(b => b.text).join('')
    },
  }
}

/** Any server with the "chat completions" interface: OpenAI, Ollama, LM Studio and many others. */
async function chat({ model, url = 'http://localhost:11434/v1' }) {
  if (!model) throw new Error('chat needs --model NAME')
  const key = process.env.AGENT_API_KEY
  return {
    name: model,
    async ask({ instructions, prompt, signal }) {
      const reply = await fetch(`${url.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(key && { authorization: `Bearer ${key}` }) },
        body: JSON.stringify({ model, messages: [{ role: 'system', content: instructions }, { role: 'user', content: prompt }] }),
        signal,
      }).catch(e => { throw new Error(`no answer from ${url} (${e.cause?.code ?? e.message})`) })
      if (!reply.ok) {
        const message = `${url} answers ${reply.status}: ${(await reply.text()).slice(0, 300)}`
        throw [400, 401, 403, 404].includes(reply.status) ? final(message) : new Error(message)
      }
      return (await reply.json()).choices?.[0]?.message?.content ?? ''
    },
  }
}

/** Runs a command line of the user, gives it a question as input and returns what it prints. */
function run(line, name, { instructions, prompt, signal }) {
  return new Promise((done, fail) => {
    // It runs in an empty place, so that agents don't read this project first.
    const child = spawn(line, { shell: true, cwd: tmpdir(), signal, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8').on('data', text => { out += text })
    child.stderr.setEncoding('utf8').on('data', text => { err += text })
    child.on('error', fail)
    child.on('close', code => {
      if (code === 0) return done(out)
      const message = `${name} failed with code ${code}: ${(err || out).trim().slice(-300)}`
      fail(code === 127 ? final(message) : new Error(message))
    })
    // A program may answer without reading everything.
    child.stdin.on('error', () => {})
    child.stdin.end(`${instructions}\n\n${prompt}\n`)
  })
}

/** Any program that reads a question from its input and prints an answer. */
async function command({ line }) {
  if (!line) throw new Error('command needs a command line, such as: command my-agent --fast')
  return { name: line, ask: request => run(line, line, request) }
}

/** Claude Code, with the account that it is signed in to. It gets no tools, settings or memory. */
async function claudeCode({ model }) {
  // The name becomes a part of a command line.
  if (model && !/^[\w.[\]-]+$/.test(model)) throw new Error(`${model} is not a model name`)
  const line = [
    'claude -p --tools "" --setting-sources "" --strict-mcp-config --no-session-persistence',
    '--system-prompt "You play a card game. Follow the instructions in the message."',
    model ? `--model "${model}"` : '',
  ].join(' ')
  const name = 'Claude Code'
  return { name, ask: request => run(`${line} --effort ${efforts[request.level] ?? 'medium'}`, name, request) }
}

/** Takes a random option, without any AI. For trying things out. */
async function standIn() {
  return {
    name: 'stand-in',
    ask: async ({ prompt }) => {
      const options = [...prompt.split('\nDecide: ')[1].matchAll(/^(\d+): /gm)].map(m => Number(m[1]))
      const pick = options[Math.floor(Math.random() * options.length)]
      return JSON.stringify({ why: 'I am only a stand-in.', choose: [pick], notes: '' })
    },
  }
}

const agents = { claude, 'claude-code': claudeCode, chat, command, 'stand-in': standIn }

export const usage = `AGENT
  claude --model NAME               Claude through Anthropic's API. Needs a key, see the README
  claude-code [--model NAME]        Claude Code, with the account it is signed in to
  chat --model NAME [--url URL]     a server that speaks "chat completions", by default Ollama on
                                    this computer. The key comes from AGENT_API_KEY
  command LINE                      any program that reads a question and prints an answer
  stand-in                          no AI, takes random options

Options, before the agent
  --level quick|normal|careful      how long it thinks (default: normal)
  --max-asks NUMBER                 most questions in one game (default: 400)
  --stops useful|possible|always    how often it is asked (default: useful)
  --timeout SECONDS                 how long one answer may take (default: 120)`

const numbers = { 'max-asks': n => ['maxAsks', n], timeout: n => ['timeout', n * 1000], port: n => ['port', n] }
const choices = { level: Object.keys(efforts), stops: ['useful', 'possible', 'always'] }

/** Reads a command line. `more` names other options that take a value. */
export function readArguments(args, more = []) {
  const options = { level: 'normal' }
  const known = ['level', 'max-asks', 'stops', 'timeout', 'model', 'url', ...more]
  let kind
  for (let i = 0; i < args.length; i++) {
    const name = args[i].replace(/^--/, '')
    if (name === args[i]) {
      if (kind) throw new Error(`${args[i]} is one word too many`)
      kind = args[i]
      if (!Object.hasOwn(agents, kind)) throw new Error(`there is no agent called ${kind}`)
      // The rest is the command line of that program.
      if (kind === 'command') return { ...options, kind, line: args.slice(i + 1).join(' ') }
      continue
    }
    const value = args[++i]
    if (!known.includes(name)) throw new Error(`unknown option --${name}`)
    if (value === undefined) throw new Error(`--${name} needs a value`)
    if (choices[name] && !choices[name].includes(value)) throw new Error(`--${name} is one of ${choices[name].join(', ')}`)
    if (numbers[name] && !(Number(value) > 0)) throw new Error(`--${name} needs a number`)
    const [key, set] = numbers[name]?.(Number(value)) ?? [name, value]
    options[key] = set
  }
  if (!kind) throw new Error('which agent?')
  return { ...options, kind }
}

/** Makes the agent of a command line: {name, ask}. */
export const connect = options => agents[options.kind](options)
