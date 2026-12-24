import { calc70 } from "./mod70"
export interface Node71 {
  id: number
  tag: string
  score: number
}

export type Formatter71 = (v: number) => string

export function calc71(x: number): number {
  const base: number = calc70(x) + 71
  return base
}

export function buildNode71(seed: number): Node71 {
  return { id: 71, tag: "large-71", score: calc71(seed) }
}
