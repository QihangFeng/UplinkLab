import { useEffect, useState } from 'react'
import { parse, stringify } from 'yaml'
import { Download, FileUp, Send } from 'lucide-react'
import { Compare } from './Compare'
import { blockId, fixture } from './model'
import type { Attempt, Batch, Trial } from './model'

type Status = {
  id: string
  definition: Batch['definition']
  trials: { id: string; state: string; trial: Trial; history?: Attempt[] }[]
}
type Result = { trial: string; evidence: { raw: string } }
const api = '/api/experiments'

async function request(path: string, init?: RequestInit) {
  const response = await fetch(api + path, init)
  if (!response.ok) {
    const text = await response.text()
    throw new Error(text || 'Scheduler unavailable. Check the Spring Boot service.')
  }
  return response.json()
}

function openBatch(status: Status, results: Result[]): Batch {
  const trials = results.map(({ trial, evidence }) => {
    const item = status.trials.find((t) => t.id === trial)!
    return { ...item.trial, id: trial, history: item.history, raw: JSON.parse(evidence.raw) }
  })
  const eligible = trials.filter((t) =>
    status.trials.every(
      (other) => blockId(other.trial) !== blockId(t) || trials.some((r) => r.id === other.id),
    ),
  )
  if (!eligible.length) throw new Error('No complete matched block. See the trial statuses below.')
  return { schema_version: 1, id: status.id, definition: status.definition, trials: eligible }
}

export default function Lab() {
  const [text, edit] = useState('')
  const [error, fail] = useState('')
  const [key, setKey] = useState<string>(() => crypto.randomUUID())
  const [id, setId] = useState(() => localStorage.getItem('uplinklab') ?? '')
  const [status, update] = useState<Status>()
  const [busy, setBusy] = useState(false)
  const [batch, show] = useState<Batch>()
  const [refresh, retry] = useState(0)
  const [preset, choose] = useState('drop')
  function change(value: string) {
    edit(value)
    setKey(crypto.randomUUID())
    fail('')
  }
  useEffect(() => {
    if (!preset) return
    const controller = new AbortController()
    fixture<Batch>(preset, controller.signal)
      .then((data) => change(stringify(data.definition)))
      .catch(() => {
        if (!controller.signal.aborted) fail('Cannot load template')
      })
    return () => controller.abort()
  }, [preset])
  useEffect(() => {
    if (!id) return
    let active = true,
      next = 0
    async function poll() {
      try {
        const result: Status = await request('/' + id)
        if (!active) return
        update(result)
        if (result.trials.some((t) => ['pending', 'running'].includes(t.state))) {
          next = window.setTimeout(poll, 1000)
        } else {
          const results = await request('/' + id + '/results')
          if (active) show(openBatch(result, results))
        }
      } catch (e) {
        if (active) fail(String(e))
      }
    }
    poll()
    return () => {
      active = false
      clearTimeout(next)
    }
  }, [id, refresh])
  const running = status?.trials.some((t) => ['pending', 'running'].includes(t.state))
  async function submit() {
    setBusy(true)
    fail('')
    try {
      parse(text)
      const response = await request('', {
        method: 'POST',
        body: text,
        headers: { 'Content-Type': 'application/yaml', 'Idempotency-Key': key },
      })
      localStorage.setItem('uplinklab', response.id)
      show(undefined)
      update(undefined)
      setId(response.id)
      setKey(crypto.randomUUID())
    } catch (e) {
      fail(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="lab console">
        <div className="controls">
          <select aria-label="Template" value={preset} onChange={(e) => choose(e.target.value)}>
            {!preset && <option value="">Custom definition</option>}
            <option value="drop">Capacity drop</option>
            <option value="fjordlink">FjordLink upload</option>
            <option value="shared">Shared uplink</option>
          </select>
          <label className="upload">
            <FileUp />
            Import YAML
            <input
              type="file"
              accept=".yaml,.yml"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                if (file) {
                  choose('')
                  change(await file.text())
                }
              }}
            />
          </label>
          <a
            download="experiment.yaml"
            href={'data:text/yaml;charset=utf-8,' + encodeURIComponent(text)}
          >
            <Download />
            Export YAML
          </a>
          <button className="primary" onClick={submit} disabled={busy || running || !text}>
            <Send />
            Submit
          </button>
        </div>
        <textarea
          aria-label="Experiment YAML"
          spellCheck={false}
          value={text}
          onChange={(e) => {
            choose('')
            change(e.target.value)
          }}
        />
        {error && (
          <p role="alert">
            {error}{' '}
            {id && (
              <button
                onClick={() => {
                  retry(refresh + 1)
                  fail('')
                }}
              >
                Refresh
              </button>
            )}
          </p>
        )}
        {status && (
          <div className="jobs">
            <b>
              {status.trials.filter((t) => t.state === 'completed').length} / {status.trials.length}{' '}
              trials complete
            </b>
            {running && (
              <button
                onClick={() =>
                  request('/' + id, { method: 'DELETE' })
                    .then(() => retry(refresh + 1))
                    .catch((e) => fail(String(e)))
                }
              >
                Cancel batch
              </button>
            )}
            {status.trials.map((t) => (
              <p key={t.id}>
                {blockId(t.trial)} · {t.trial.policy} · {t.state}
              </p>
            ))}
          </div>
        )}
      </div>
      {batch && <Compare key={batch.id} batch={batch} scenario="local" />}
    </>
  )
}
