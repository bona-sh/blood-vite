import { compute5 } from "./mod5"
export interface Metric6 {
  id: number
  label: string
  value: number
}

export function compute6(n: number): number {
  return compute5(n) + 6
}

export function createMetric6(seed: number): Metric6 {
  return {
    id: 6,
    label: "module-6",
    value: compute6(seed),
  }
}
