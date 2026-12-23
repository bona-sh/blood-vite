import { calc51 } from "./mod51"
export interface Node52 {
  id: number
  tag: string
  score: number
}

export type Formatter52 = (v: number) => string

export function calc52(x: number): number {
  const base: number = calc51(x) + 52
  return base
}

export function buildNode52(seed: number): Node52 {
  return { id: 52, tag: "large-52", score: calc52(seed) }
}
