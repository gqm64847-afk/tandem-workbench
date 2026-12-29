export const defaultTask: string
export const returnTask: string
export const maxRelay: number
export function relayText(input: {
  agent: string
  label?:string
  note?: string
  quote?: string
  returning?: boolean
}): string

export function relayBody(message: {
  text: string
  role: string
  relay?: { from: string; returning: boolean }
},label?:string): string
