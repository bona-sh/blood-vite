import { calc99 } from "./mod99"
export interface Node100 {
  id: number
  tag: string
  score: number
}

export type Formatter100 = (v: number) => string

export function calc100(x: number): number {
  const base: number = calc99(x) + 100
  return base
}

export function buildNode100(seed: number): Node100 {
  return { id: 100, tag: "large-100", score: calc100(seed) }
}
