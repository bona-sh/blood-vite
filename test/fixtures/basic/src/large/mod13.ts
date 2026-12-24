import { calc12 } from "./mod12"
export interface Node13 {
  id: number
  tag: string
  score: number
}

export type Formatter13 = (v: number) => string

export function calc13(x: number): number {
  const base: number = calc12(x) + 13
  return base
}

export function buildNode13(seed: number): Node13 {
  return { id: 13, tag: "large-13", score: calc13(seed) }
}
