import { calc28 } from "./mod28"
export interface Node29 {
  id: number
  tag: string
  score: number
}

export type Formatter29 = (v: number) => string

export function calc29(x: number): number {
  const base: number = calc28(x) + 29
  return base
}

export function buildNode29(seed: number): Node29 {
  return { id: 29, tag: "large-29", score: calc29(seed) }
}
