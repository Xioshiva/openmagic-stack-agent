# OpenMagic Stack: AI agent player

Lets an AI agent, such as Claude or a model on your own computer, play in a seat of a game with the rules engine
[OpenMagic Stack](https://github.com/Xioshiva/openmagic-stack).
At each decision that matters it gets what its player may see and a list of the legal
options, and answers with the number of one. It can't cheat and can't break the rules.

It adds itself to the [browser interface](https://github.com/Xioshiva/openmagic-stack-web) and to the engine's
terminal program. Neither of them knows about it.

> Unofficial fan project, not affiliated with Wizards of the Coast. See [NOTICE.md](NOTICE.md).

## Get it

You need [Node](https://nodejs.org) 20 or newer, Rust, and wasm-bindgen in the version that
`web/engine/crates/wasm/build.sh` explains at its top. The browser interface and the engine come along as git submodules,
at the commits that this was tested with.

```sh
git clone --recurse-submodules https://github.com/Xioshiva/openmagic-stack-agent
cd openmagic-stack-agent
web/engine/crates/wasm/build.sh web    # to play in the browser
```

## Play in the browser

```sh
node server.js claude-code
```

Open the address that it prints, choose **AI agent** as the bot and start the game.
Under Options, **Show what the AI thinks** writes its reasons into the log. They can give
away its hand, so they are off at first.

`./bundle.sh game.html` makes one HTML file of the page. With that file you need no engine build:
`node server.js --page game.html claude-code`.

## Play in the terminal

```sh
cargo build --release --manifest-path web/engine/Cargo.toml -p rules-cli
web/engine/target/release/rules-cli play --b "cmd:node cli.js claude-code"
web/engine/target/release/rules-cli selfplay 10 --a "cmd:node cli.js claude-code"
```

The last line measures the agent against the rules bot. `--thoughts`, before the
agent, prints its reasons.

## Agents

| Agent | What you need |
|---|---|
| `claude-code` | [Claude Code](https://code.claude.com), signed in. Uses that account |
| `claude --model NAME` | An account for Anthropic's API, see below. [List of models](https://platform.claude.com/docs/en/about-claude/models/overview) |
| `chat --model NAME [--url URL]` | Any server with the "chat completions" interface. Without a URL it asks [Ollama](https://ollama.com) on this computer, which costs nothing. For a service with a key, set `AGENT_API_KEY` |
| `command LINE` | Any program that reads a question from its input and prints an answer |
| `stand-in` | Nothing. It takes random options, to try things out without an AI |

For `claude`, install its package and sign in once:

```sh
npm install
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

To add another service, write one more function in `agents.js`.

Options go before the agent:

| Option | Meaning |
|---|---|
| `--level quick`, `normal`, `careful` | How long it thinks. In the browser you choose this with the bot |
| `--stops useful`, `possible`, `always` | How often it is asked. `useful` leaves out the moments when hardly anybody acts |
| `--max-asks 400` | After this many questions in a game, the rules bot plays on |
| `--timeout 120` | How many seconds one answer may take |
| `--port 8000` | Only for the server |

## What it costs

One question is about 1,000 tokens long, more on a full table. A test game of nine turns took
about 50 questions. The answers are short, but models also charge for their thinking, which
is often the larger part. A higher level thinks more.

## When the agent fails

An answer that makes no sense is asked for once more. If that fails too, or the agent can't be
reached, the rules bot takes this decision, and the log says why. After three failures in a row the
agent is not asked again in that game, so a wrong key can't cause hundreds of requests.

## Keys

The page never gets a key. The server keeps it, listens only on your own computer and
answers only its own page. Keys come from environment variables or from the sign-in, never
from files in this project, and are in no log or saved game.

## On claude.ai

The file from `./bundle.sh` also works as an artifact on claude.ai. If the artifact is allowed to
ask Claude (the capability `sample`), **AI agent** needs no server and no key. It uses the
account of whoever has the page open, and asks them first. Card pictures can't load there.

## How it works

| File | What it does |
|---|---|
| `player.js` | One seat. Asks the agent, checks the answer, keeps its notes. Knows no service |
| `describe.js` | Writes down the table and the options |
| `agents.js` | How to reach each agent, for Node |
| `web.js` | How the game page reaches one |
| `start.js`, `bundle.sh` | Start the page with the agent in its menu, and make one file of it |
| `web/` | The browser interface, as a git submodule, with the engine in `web/engine/` |
| `server.js`, `cli.js` | The two programs above |
| `test.mjs` | Plays whole games without any AI: `node test.mjs` |

- Every question stands alone: the rules of the answer, what happened since the last one, the
  agent's own notes, its decisions this turn, the table with the text of each card, and the options.
- The agent answers with a reason, the option and new notes, as JSON. The notes are all that it
  remembers.
- It names all attackers or blockers in one answer, although the engine asks for them one by one.
- Cards that an effect shows it come with its next question, because the engine shows them only once.
- It is not asked when there is only one option, when nothing useful can be done, or to pay mana.
  The engine pays by itself, which is sometimes not how an expert would do it.
- Its answers are numbers from a list, so text on a card or a player's name can at worst make it play badly.

Before you run the tests, build what they use: `web/engine/crates/wasm/build.sh web` and
`cargo build --manifest-path web/engine/Cargo.toml -p rules-cli`. They take the terminal program from
`web/engine/target/release` or else `web/engine/target/debug`, so an old build in there makes them fail.

To use it in your own interface, make an `AgentPlayer` with your own `ask` function and call
`choose` with each [update](https://github.com/Xioshiva/openmagic-stack/blob/main/docs/SESSION.md) of its seat. It needs `web/game.js`.

## A newer page or engine

The page names the engine that it works with, so both move together:

```sh
git -C web fetch origin && git -C web checkout origin/main
git submodule update --init --recursive
web/engine/crates/wasm/build.sh web && node test.mjs
git commit -m "Use a newer page and engine" web
```

## License

[GPL-3.0-or-later](LICENSE), with the [notice](NOTICE.md) about Wizards' content. This project was part of the
[engine's repository](https://github.com/Xioshiva/openmagic-stack) until the end of 2026, and older commits mention files there.
