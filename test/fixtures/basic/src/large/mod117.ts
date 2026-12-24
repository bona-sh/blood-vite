import { calc116 } from "./mod116"
export interface Node117 {
  id: number
  tag: string
  score: number
}

export type Formatter117 = (v: number) => string

export function calc117(x: number): number {
  const base: number = calc116(x) + 117
  return base
}

export function buildNode117(seed: number): Node117 {
  return { id: 117, tag: "large-117", score: calc117(seed) }
}
