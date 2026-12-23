import { calc113 } from "./mod113"
export interface Node114 {
  id: number
  tag: string
  score: number
}

export type Formatter114 = (v: number) => string

export function calc114(x: number): number {
  const base: number = calc113(x) + 114
  return base
}

export function buildNode114(seed: number): Node114 {
  return { id: 114, tag: "large-114", score: calc114(seed) }
}
