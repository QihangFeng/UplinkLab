import { lazy, StrictMode, Suspense, use, useDeferredValue, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowUpRight, Github, Layers3, Network, ShieldCheck, Terminal } from 'lucide-react'
import '@fontsource-variable/roboto'
import './style.css'
import { Compare } from './Compare'
import { ReplayPending } from './Player'
import { fixture } from './model'
import type { Batch } from './model'
import { Recovery } from './Recovery'
import type { RecoveryData } from './Recovery'

const Lab = import.meta.env.MODE === 'lab' ? lazy(() => import('./Lab')) : null
const sections = [
  {
    key: 'queues',
    name: 'Queue policies',
    icon: Layers3,
    title: 'Can an alarm beat a busy upload?',
    intro:
      'A device sends urgent alarms while backing up files. Watch how the router decides which packets go first.',
  },
  {
    key: 'gateways',
    name: 'Gateways',
    icon: Network,
    title: 'Who gets the bandwidth?',
    intro:
      'Two gateways share one internet connection. Compare fixed limits with a controller that adjusts each gateway’s share.',
  },
  {
    key: 'recovery',
    name: 'Worker recovery',
    icon: ShieldCheck,
    title: 'What if a worker stops responding?',
    intro: 'Two workers run the same trial. Watch how the schedulers protect the result when the first worker returns.',
  },
  ...(Lab
    ? [
        {
          key: 'lab',
          name: 'Local lab',
          icon: Terminal,
          title: 'Local experiments',
          intro: 'Edit an embedded YAML definition and submit it to the local scheduler.',
        },
      ]
    : []),
]

// Keep one stable promise per static recording across renders and return visits.
const recordings = new Map<string, Promise<Batch | RecoveryData | null>>()
function recording(name: string) {
  let request = recordings.get(name)
  if (!request) {
    request = fixture<Batch | RecoveryData>(name).catch(() => null)
    recordings.set(name, request)
  }
  return request
}

function Recorded({
  name,
  queue,
  select,
}: {
  name: string
  queue: string
  select: (s: string) => void
}) {
  const data = use(recording(name))
  if (!data)
    return (
      <div role="alert">
        Unable to load replay. <button onClick={() => location.reload()}>Retry</button>
      </div>
    )
  return 'trials' in data ? (
    <Compare key={name} batch={data} scenario={queue} selectScenario={select} />
  ) : (
    <Recovery data={data} />
  )
}
function App() {
  const [hash, setHash] = useState(location.hash)
  const [queue, select] = useState('drop')
  useEffect(() => {
    const sync = () => setHash(location.hash)
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [])
  const selected = sections.find((s) => '#' + s.key === hash) ?? sections[0]
  // Update controls immediately, but commit the heading and replay together once ready.
  const page = useDeferredValue(selected)
  const scenario = useDeferredValue(queue)
  const pending = page !== selected || scenario !== queue
  const replay = page.key === 'queues' ? scenario : page.key === 'gateways' ? 'shared' : 'recovery'
  return (
    <>
      <header>
        <div className="wrap bar">
          <a className="logo" href="#queues">
            <img width="34" alt="" src="./mark.svg" />
            UplinkLab
          </a>
          <nav>
            {sections.map(({ name, key, icon: Icon }) => (
              <a
                key={key}
                href={'#' + key}
                aria-current={key === selected.key ? 'page' : undefined}
              >
                <Icon />
                {name}
              </a>
            ))}
          </nav>
          <a
            className="github"
            href="https://github.com/QihangFeng/UplinkLab"
            target="_blank"
            rel="noreferrer"
          >
            <Github />
            GitHub
            <ArrowUpRight />
          </a>
        </div>
      </header>
      <main className="wrap" aria-busy={pending} inert={page !== selected}>
        <Suspense fallback={<p role="status">Loading replay…</p>}>
          <div className="intro">
            <div>
              <div className="eyebrow">
                <i />
                {page.key === 'lab' ? 'Local service' : 'Recorded experiment'}
              </div>
              <h1>{page.title}</h1>
              <p>{page.intro}</p>
            </div>
          </div>
          {page.key === 'lab' && Lab ? (
            <Lab />
          ) : (
            <ReplayPending value={pending}>
              <Recorded name={replay} queue={queue} select={select} />
            </ReplayPending>
          )}
        </Suspense>
      </main>
      <footer className="wrap">
        UplinkLab <span>·</span> Qihang Feng
      </footer>
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
