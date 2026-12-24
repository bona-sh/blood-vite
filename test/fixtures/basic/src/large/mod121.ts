import { calc120 } from "./mod120"
export interface Node121 {
  id: number
  tag: string
  score: number
}

export type Formatter121 = (v: number) => string

export function calc121(x: number): number {
  const base: number = calc120(x) + 121
  return base
}

export function buildNode121(seed: number): Node121 {
  return { id: 121, tag: "large-121", score: calc121(seed) }
}
