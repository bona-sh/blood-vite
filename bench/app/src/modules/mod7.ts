import { compute6 } from "./mod6"
export interface Metric7 {
  id: number
  label: string
  value: number
}

export function compute7(n: number): number {
  return compute6(n) + 7
}

export function createMetric7(seed: number): Metric7 {
  return {
    id: 7,
    label: "module-7",
    value: compute7(seed),
  }
}
