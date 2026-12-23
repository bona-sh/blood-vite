import { compute15 } from "./mod15"
export interface Metric16 {
  id: number
  label: string
  value: number
}

export function compute16(n: number): number {
  return compute15(n) + 16
}

export function createMetric16(seed: number): Metric16 {
  return {
    id: 16,
    label: "module-16",
    value: compute16(seed),
  }
}
