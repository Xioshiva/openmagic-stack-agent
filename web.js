// Lets an AI agent play in the game page (the submodule web/). The page never holds a key. It
// asks through whichever of these is there:
// - Claude itself, when the page is published as an artifact on claude.ai. This
//   uses the account of whoever has the page open, and asks them first.
// - the small server next to this file, server.js
import { AgentPlayer } from './player.js'

const final = message => Object.assign(new Error(message), { final: true })

/** What people can do about it. Every other failure may pass by itself. */
const trouble = {
  not_granted: final('This page may not use Claude'),
  sampling_disabled: final('Claude is not available for this account'),
  not_declared: final('This page is published without the right to ask Claude'),
  capability_disabled: final('Claude is not available in this view'),
  capability_removed: final('Claude is not available in this view'),
  session_expired: final('You have to sign in to Claude again'),
  rate_limited: new Error('Claude is busy, or you have reached a usage limit'),
}
const tiers = { quick: 'quick', normal: 'default', careful: 'complex' }

function askClaude(sample) {
  return async ({ instructions, prompt, level, signal }) => {
    try {
      const { text } = await sample(`${instructions}\n\n${prompt}`, { modelTier: tiers[level], cache: false, signal })
      return text
    } catch (e) {
      throw trouble[e?.code] ?? new Error(`Claude gave no answer (${e?.code ?? e?.message ?? e})`)
    }
  }
}

async function askServer({ instructions, prompt, level, signal }) {
  const reply = await fetch('/agent', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ instructions, prompt, level }),
    signal,
  })
  const { text, error, final: over } = await reply.json()
  if (error) throw over ? final(error) : new Error(error)
  return text
}

/** {ask}, and what else the server wants for the AgentPlayer. */
async function findAgent() {
  const sample = await globalThis.claude?.use?.('sample')
  if (sample) return { ask: askClaude(sample) }
  const server = await fetch('/agent').then(r => (r.ok ? r.json() : null)).catch(() => null)
  if (server?.agent) return { ...server.options, ask: askServer }
  throw new Error('There is no AI agent here. https://github.com/Xioshiva/openmagic-stack-agent says how to start one on your computer.')
}

const player = (name, level) => ({
  name,
  join: async ({ deck }) => new AgentPlayer({ ...await findAgent(), deck, level }),
})

export const players = {
  agent: player('AI agent', 'normal'),
  'agent-quick': player('AI agent, quick', 'quick'),
  'agent-careful': player('AI agent, careful', 'careful'),
}
