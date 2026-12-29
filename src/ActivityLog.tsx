import { useOptions } from './customize'
import { useState, useEffect, useRef } from 'react'
import { CaretRight, CircleDashed, CheckCircle, Brain, Wrench, ChatCircleDots } from '@phosphor-icons/react'
import type { Activity, Agent } from './store'
import { names } from './data'
import { AgentIcon } from './ui'

function Elapsed({ start }: { start: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - start) / 1000))
  return (
    <time>
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </time>
  )
}
export function ActivityLog({
  agent,
  entries,
  active = false,
  started,
  expanded = false,
}: {
  agent: Agent
  entries: Activity[]
  active?: boolean
  started?: number
  expanded?: boolean
}) {
  const { activity } = useOptions()
  const [open, setOpen] = useState(activity && (active || expanded))
  useEffect(() => {
    setOpen(activity && (active || expanded))
  }, [activity, active, expanded])
  const first = useRef(Date.now())
  const hasSummary = entries.some((e) => e.kind === 'summary')
  const label = hasSummary ? '思考摘要与执行过程' : '执行过程'
  return (
    <div className={'activity-log' + (active ? ' working' : '')}>
      {active && (
        <div className="thinking" role="status">
          <AgentIcon agent={agent} size={19} />
          {names[agent]} 正在处理
          <Elapsed start={started || first.current} />
          <span className="activity-dots">•••</span>
        </div>
      )}
      {!!entries.length && (
        <>
          <button
            type="button"
            className="activity-toggle"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
          >
            {active ? <CircleDashed className="busy-wheel" size={16} /> : <CheckCircle size={16} />}
            {label}
            <span>{entries.length}</span>
            <CaretRight size={13} />
          </button>
          {open && (
            <ol aria-label={label}>
              {entries.map((step, i) => (
                <li key={i}>
                  {step.kind === 'summary' ? (
                    <Brain />
                  ) : step.kind === 'tool' ? (
                    <Wrench />
                  ) : (
                    <ChatCircleDots />
                  )}
                  <div>
                    {step.kind === 'summary' && <strong>思考摘要</strong>}
                    {step.text}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  )
}
