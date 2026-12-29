import { useState } from 'react'

type Accepted = { id: string; turnId?: string }
type Receipt = ({ status: 'accepted' } & Accepted) | { status: 'pending' | 'unknown' | 'rejected' }
type Transport = <T>(path: string, data: object, signal?: AbortSignal) => Promise<T>
type Status = { retry?: () => void; keep: () => void; message: string }
export class TransportFailure extends Error {}

// A broken POST response is ambiguous. Check only the receipt, never replay
// the turn. The normal success path still owns the original files and draft.
export function useDelivery(request: Transport) {
  const [checking, change] = useState<Record<string, Status>>({})
  async function submit(id: string, payload: object) {
    const requestId = crypto.randomUUID()
    try {
      return await request<Accepted>('turns', { ...payload, requestId })
    } catch (error) {
      if (!(error instanceof TransportFailure)) throw error
    }
    const controller = new AbortController()
    const signal = controller.signal
    const keep = () => controller.abort()
    const set = (value: Status) => change((old) => ({ ...old, [id]: value }))
    function pause(ms: number, message: string) {
      if (signal.aborted) return
      return new Promise<void>((resolve) => {
        const retry = () => {
          clearTimeout(timer)
          window.removeEventListener('online', retry)
          signal.removeEventListener('abort', retry)
          resolve()
        }
        const timer = window.setTimeout(retry, ms)
        window.addEventListener('online', retry)
        signal.addEventListener('abort', retry)
        set({ message, retry, keep })
      })
    }
    try {
      let misses = 0
      for (let attempt = 0; !signal.aborted && attempt < 16; attempt++) {
        set({ message: '正在核对发送状态，不会重复发送。', keep })
        const result = await request<Receipt>(
          'turns/receipt',
          { requestId },
          AbortSignal.any([signal, AbortSignal.timeout(4000)]),
        ).catch((error) => {
          if (error instanceof TransportFailure) return null
          throw new Error('未能读取发送回执。请先同步会话，确认上一轮是否已执行。')
        })
        if (signal.aborted) break
        if (result?.status === 'accepted') return result
        if (result?.status === 'rejected') throw new Error('本机未接受这条请求，输入已保留。请检查后再发送。')
        if (result?.status === 'unknown' && ++misses >= 3) break
        await pause(
          Math.min(10000, 450 * 2 ** attempt),
          result ? '暂未收到发送回执，正在核对。' : '本机连接中断，恢复后会自动核对。',
        )
      }
      throw new Error('未能确认发送状态，输入已保留。请先同步会话，确认上一轮是否已执行。')
    } finally {
      change((old) => {
        const next = { ...old }
        delete next[id]
        return next
      })
    }
  }
  return { submit, checking }
}
