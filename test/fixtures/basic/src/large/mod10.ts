import { calc9 } from "./mod9"
export interface Node10 {
  id: number
  tag: string
  score: number
}

export type Formatter10 = (v: number) => string

export function calc10(x: number): number {
  const base: number = calc9(x) + 10
  return base
}

export function buildNode10(seed: number): Node10 {
  return { id: 10, tag: "large-10", score: calc10(seed) }
}
