import { CheckCircle2, CircleX, Database, MonitorCog, Server } from 'lucide-react'
import './recovery.css'

function Signal({ label, progress, tone }: { label: string; progress?: number; tone: string }) {
  return (
    <div className={'signal ' + tone} aria-hidden="true">
      <span>{label}</span>
      {progress !== undefined && <i style={{ left: progress * 100 + '%' }} />}
    </div>
  )
}

export function RecoveryScene({
  step,
  progress,
  count,
}: {
  step: number
  progress: number
  count: number
}) {
  const claimed = step >= 2
  const saved = step >= 3
  const rejected = step === 4
  // Only the attempt boundaries are timestamped. Animate the message routes
  // within each interval, leaving the recorded event times unchanged.
  const assigning = step === 0 && progress < 0.22
  const submitting = step === 2 && progress >= 0.65
  const storing = step === 2 && progress >= 0.83
  const [aState, aLabel, aTone] = [
    assigning ? ['Claimed', 'Attempt 1', 'active'] : ['Paused', 'No heartbeat', 'warn'],
    ['Expired', 'Lease expired', 'warn'],
    ['Expired', 'Lease expired', 'warn'],
    ['Returning', 'Late result', 'active'],
    ['Rejected', 'Stale attempt', 'error'],
  ][step]
  const bTone = saved ? 'success' : claimed ? 'active' : 'idle'
  const bLabel = [
    'Standby',
    'Takeover',
    submitting ? 'Result' : 'Working',
    'Attempt 2',
    'Attempt 2',
  ][step]
  return (
    <div className="handoff diagram" role="group" aria-label="Trial ownership and stored results">
      <div className={'node worker-a ' + aTone}>
        <MonitorCog />
        <div>
          <strong>Worker A</strong>
          <span>{aState}</span>
        </div>
      </div>
      <Signal
        tone={aTone}
        label={aLabel}
        progress={assigning ? 1 - progress / 0.22 : step === 3 ? progress : undefined}
      />
      <div className={'node schedulers ' + (saved ? 'success' : step === 1 ? 'warn' : 'active')}>
        <div className="replicas" role="img" aria-label="Two scheduler replicas">
          <Server />
          <Server />
        </div>
        <strong>Schedulers</strong>
        <span>
          {['A owns trial', 'Reassigning', 'B owns trial', 'Completed', 'Completed'][step]}
        </span>
        <small>{claimed ? 'Attempt 2' : 'Attempt 1'}</small>
        <div className="attempt-progress" aria-hidden="true">
          <i style={{ width: (saved ? 1 : progress) * 100 + '%' }} />
        </div>
      </div>
      <Signal
        tone={saved ? 'success' : 'active'}
        label={saved ? 'Saved' : storing ? 'Store result' : 'Trial record'}
        progress={storing ? (progress - 0.83) / 0.17 : undefined}
      />
      <div className={'node store ' + (saved ? 'success' : 'idle')}>
        <Database />
        <strong>PostgreSQL</strong>
        <span>
          {saved ? count : 0} {saved && count === 1 ? 'result' : 'results'}
        </span>
        {saved && <CheckCircle2 className="stamp" />}
      </div>
      <div className={'node worker-b ' + bTone}>
        <MonitorCog />
        <div>
          <strong>Worker B</strong>
          <span>{saved ? 'Accepted' : claimed ? 'Running' : 'Waiting'}</span>
        </div>
      </div>
      <Signal
        tone={step === 1 ? 'active' : bTone}
        label={bLabel}
        progress={
          step === 1 ? 1 - progress : submitting && !storing ? (progress - 0.65) / 0.18 : undefined
        }
      />
      {rejected && <CircleX className="blocked" aria-label="Stale result blocked" />}
    </div>
  )
}
