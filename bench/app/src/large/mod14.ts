import { calc13 } from "./mod13"
export interface Node14 {
  id: number
  tag: string
  score: number
}

export type Formatter14 = (v: number) => string

export function calc14(x: number): number {
  const base: number = calc13(x) + 14
  return base
}

export function buildNode14(seed: number): Node14 {
  return { id: 14, tag: "large-14", score: calc14(seed) }
}
