import { calc176 } from "./mod176"
export interface Node177 {
  id: number
  tag: string
  score: number
}

export type Formatter177 = (v: number) => string

export function calc177(x: number): number {
  const base: number = calc176(x) + 177
  return base
}

export function buildNode177(seed: number): Node177 {
  return { id: 177, tag: "large-177", score: calc177(seed) }
}
