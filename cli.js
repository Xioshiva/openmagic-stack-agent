#!/usr/bin/env node
// Lets an AI agent play in the terminal program, which starts this file for each
// game: rules-cli play --b "cmd:node addons/agent/cli.js claude-code"
// See docs/BOTS.md for the messages.
import { createInterface } from 'node:readline'
import { connect, readArguments, usage } from './agents.js'
import { AgentPlayer } from './player.js'

/** A message for bot programs has the same content as an update of a session. */
function asUpdate({ view, question, options, events }) {
  const { kind, options: choices } = view.decision
  return {
    view,
    seat: view.viewer,
    events: events.map(text => ({ text })),
    decision: { kind, question, options: options.map((text, index) => ({ index, text, choice: choices[index] })) },
  }
}

const say = text => process.stderr.write(`${text}\n`)

const args = process.argv.slice(2)
const thoughts = args.includes('--thoughts')
let player
let name
try {
  const options = readArguments(args.filter(a => a !== '--thoughts'))
  const agent = await connect(options)
  name = agent.name
  player = new AgentPlayer({ ...options, ask: agent.ask })
} catch (e) {
  say(`${e.message}\n\nnode addons/agent/cli.js [--thoughts] [OPTIONS] AGENT\n\n${usage}\n  --thoughts                        print the agent's reasons`)
  process.exit(1)
}

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line)
  if (!message.options.length) break
  const { option, why, problem } = await player.choose(asUpdate(message))
  if (problem) say(`${name}: ${problem} The built-in bot decides.`)
  if (thoughts && why) say(`${name}: ${why}`)
  // Without an answer, the engine's own bot takes over for this decision.
  process.stdout.write(`${option ?? 'rules'}\n`)
}
if (thoughts) say(`${name} was asked ${player.asked} times.`)
process.exit(0)
