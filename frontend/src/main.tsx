import { lazy, StrictMode, Suspense, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowUpRight, Github, Layers3, Network, ShieldCheck, Terminal } from 'lucide-react'
import '@fontsource-variable/roboto'
import './style.css'
import { Compare } from './Compare'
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
    title: 'Queue policy replay',
    intro: 'Compare alarm delivery and TCP goodput as uplink capacity changes.',
  },
  {
    key: 'gateways',
    name: 'Gateways',
    icon: Network,
    title: 'Shared uplink replay',
    intro: 'See how two gateways share bandwidth as demand shifts and the controller restarts.',
  },
  {
    key: 'recovery',
    name: 'Worker recovery',
    icon: ShieldCheck,
    title: 'Worker recovery replay',
    intro: 'Follow a single trial through lease expiry, reassignment and a late result.',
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
function Recorded({ name, select }: { name: string; select: (s: string) => void }) {
  const [data, load] = useState<Batch | RecoveryData>()
  const [failed, fail] = useState(false)
  useEffect(() => {
    const c = new AbortController()
    fixture<Batch | RecoveryData>(name, c.signal)
      .then(load)
      .catch(() => {
        if (!c.signal.aborted) fail(true)
      })
    return () => c.abort()
  }, [name])
  if (failed)
    return (
      <div role="alert">
        Unable to load replay. <button onClick={() => location.reload()}>Retry</button>
      </div>
    )
  if (!data) return <p role="status">Loading replay…</p>
  return 'trials' in data ? (
    <Compare batch={data} scenario={name} selectScenario={select} />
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
  const page = sections.find((s) => '#' + s.key === hash) ?? sections[0]
  const replay = page.key === 'queues' ? queue : page.key === 'gateways' ? 'shared' : 'recovery'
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
              <a key={key} href={'#' + key} aria-current={key === page.key ? 'page' : undefined}>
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
      <main className="wrap">
        <div className="intro">
          <div>
            <div className="eyebrow">
              <i />
              {page.key === 'lab' ? 'Local service' : 'Recorded experiment'}
            </div>
            <h1>{page.title}</h1>
            <p>{page.intro}</p>
          </div>
          {page.key === 'queues' && (
            <img
              className="network"
              src="./network.svg"
              alt="Sender connected through a rate-limited router to a receiver"
            />
          )}
        </div>
        {page.key === 'lab' && Lab ? (
          <Suspense fallback="Loading…">
            <Lab />
          </Suspense>
        ) : (
          <Recorded key={replay} name={replay} select={select} />
        )}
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
