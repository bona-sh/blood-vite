import { calc174 } from "./mod174"
export interface Node175 {
  id: number
  tag: string
  score: number
}

export type Formatter175 = (v: number) => string

export function calc175(x: number): number {
  const base: number = calc174(x) + 175
  return base
}

export function buildNode175(seed: number): Node175 {
  return { id: 175, tag: "large-175", score: calc175(seed) }
}
