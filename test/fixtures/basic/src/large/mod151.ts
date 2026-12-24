import { calc150 } from "./mod150"
export interface Node151 {
  id: number
  tag: string
  score: number
}

export type Formatter151 = (v: number) => string

export function calc151(x: number): number {
  const base: number = calc150(x) + 151
  return base
}

export function buildNode151(seed: number): Node151 {
  return { id: 151, tag: "large-151", score: calc151(seed) }
}
