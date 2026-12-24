import { calc71 } from "./mod71"
export interface Node72 {
  id: number
  tag: string
  score: number
}

export type Formatter72 = (v: number) => string

export function calc72(x: number): number {
  const base: number = calc71(x) + 72
  return base
}

export function buildNode72(seed: number): Node72 {
  return { id: 72, tag: "large-72", score: calc72(seed) }
}
