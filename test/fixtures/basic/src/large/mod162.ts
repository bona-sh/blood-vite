import { calc161 } from "./mod161"
export interface Node162 {
  id: number
  tag: string
  score: number
}

export type Formatter162 = (v: number) => string

export function calc162(x: number): number {
  const base: number = calc161(x) + 162
  return base
}

export function buildNode162(seed: number): Node162 {
  return { id: 162, tag: "large-162", score: calc162(seed) }
}
