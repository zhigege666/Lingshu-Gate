import { FilterRadio } from "@/components/filter-radio"
import type { OriginFilter } from "@/features/service-origin"

export function ServiceOriginFilter({ value, onChange, zh, disabled }: {
  value: OriginFilter
  onChange: (value: OriginFilter) => void
  zh: boolean
  disabled?: boolean
}) {
  return <FilterRadio label={zh ? "服务来源" : "Service origin"} hideLabel disabled={disabled} value={value} options={[
    { value: "all", label: zh ? "全部来源" : "All origins" },
    { value: "local", label: zh ? "本地" : "Local" },
    { value: "remote", label: zh ? "远程" : "Remote" },
  ]} onChange={next => onChange(next as OriginFilter)} />
}
