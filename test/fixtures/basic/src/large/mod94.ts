import { calc93 } from "./mod93"
export interface Node94 {
  id: number
  tag: string
  score: number
}

export type Formatter94 = (v: number) => string

export function calc94(x: number): number {
  const base: number = calc93(x) + 94
  return base
}

export function buildNode94(seed: number): Node94 {
  return { id: 94, tag: "large-94", score: calc94(seed) }
}
