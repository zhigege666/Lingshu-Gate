import { useCallback, useEffect, useRef, useState } from "react"
import { Alert, Button, Tag } from "antd"
import { UploadOutlined } from "@ant-design/icons"
import { skillApi, type Skill } from "@/api/skills"
import { PageHeader, PageToolbar } from "@/components/page-shell"
import { usePageRefresh } from "@/components/page-refresh"
import { ListPagination, ListViewport, RemainingList, useListPage } from "@/components/list-pagination"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { SkillUploadDialog } from "@/features/skills/upload-dialog"
import { SkillVersionDialog } from "@/features/skills/version-dialog"
import { SkillClientGrantDialog } from "@/features/skills/client-grant-dialog"
import { publishedSkill, type PublishedSkill } from "@/features/skills/skill-grants"
import { TableEmptyRow } from "@/pages/page-utils"
import { formatDateTime } from "@/lib/utils"
import type { Locale, TFunction } from "@/i18n"
import { navigationCopy } from "@/i18n/namespaces/navigation"

export function SkillLibraryPage({ locale, t, onAuthorize }: { locale: Locale; t: TFunction; onAuthorize?: () => void }) {
  const zh = locale === "zh-CN"
  const [items, setItems] = useState<Skill[]>([])
  const [query, setQuery] = useState("")
  const [busy, setBusy] = useState(true)
  const [failed, setFailed] = useState(false)
  const [upload, setUpload] = useState(false)
  const [target, setTarget] = useState<{ id: string; digest?: string } | null>(null)
  const [grant, setGrant] = useState<{ skill: PublishedSkill; published: boolean } | null>(null)
  const [notice, setNotice] = useState<"existing" | "published" | "disabled" | "uploaded" | null>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const generation = useRef(0)
  const load = useCallback(async () => {
    const current = ++generation.current
    setBusy(true)
    setFailed(false)
    try {
      const response = await skillApi.list()
      if (generation.current === current) setItems(response.skills)
    } catch {
      if (generation.current === current) setFailed(true)
    } finally {
      if (generation.current === current) setBusy(false)
    }
  }, [])
  useEffect(() => { void load(); return () => { generation.current++ } }, [load])
  usePageRefresh(load, busy || upload || Boolean(target) || Boolean(grant))
  const term = query.trim().toLowerCase()
  const filtered = items.filter(item => [item.name, item.description].some(text => text.toLowerCase().includes(term)))
  const paging = useListPage(filtered, query)
  const empty = busy ? t("loadingData") : failed ? t("error") : term ? t("noMatchingRecords")
    : zh ? "还没有 Skill，上传 ZIP、文件夹或 SKILL.md 开始。" : "Upload a ZIP, folder or SKILL.md to get started."
  const notices = {
    existing: zh ? "该内容已经保存，已打开对应版本。" : "This content already exists. Its version was opened.",
    uploaded: zh ? "已保存版本。核对内容后再发布。" : "Saved. Review the contents before publishing.",
    published: zh ? "发布成功。新客户端需要单独授权。" : "Published. New clients need a separate grant.",
    disabled: zh ? "已停用此 Skill 并清除关联的客户端授权。" : "Skill disabled and its client grants removed.",
  }
  return <div className="space-y-4">
    <PageHeader title="Skills" helpLabel={t("pageHelp")} closeLabel={t("close")}
      helpContent={<p>{zh ? "每个 Skill 按名称管理。上传不会自动发布。客户端只能检索和读取你为该授权勾选的已发布版本，Gate 不执行包内脚本。" : "Skills are grouped by name. Uploads are not published automatically. Clients can only search and read published skills assigned to their authorization. Gate does not run scripts."}</p>}
      toolbar={<PageToolbar query={query} onQueryChange={setQuery} clearLabel={t("clearSearch")}
        placeholder={zh ? "搜索名称或最新描述" : "Search name or latest description"} resultCount={filtered.length} resultLabel="Skills" />}
      actions={<>
        {onAuthorize && <Button onClick={onAuthorize}>{navigationCopy(locale).labels.myConnections}</Button>}
        <Button type="primary" icon={<UploadOutlined />} onClick={event => { trigger.current = event.currentTarget; setNotice(null); setUpload(true) }}>{zh ? "上传 Skill" : "Upload skill"}</Button>
      </>} />
    {failed && <Alert type="error" showIcon title={zh ? "列表读取失败，现有记录可能已过期。" : "Load failed. Existing records may be stale."}
      action={<Button onClick={() => void load()}>{t("retry")}</Button>} />}
    {notice && !grant && <Alert type="success" showIcon closable title={notices[notice]} onClose={() => setNotice(null)} />}
    <RemainingList className="gate-table-card">
      <ListViewport viewport={paging.viewport} label="Skills">
        <Table><TableHeader><TableRow>
          <TableHead>{zh ? "名称与最新描述" : "Name and latest description"}</TableHead>
          <TableHead>{zh ? "发布版本" : "Published"}</TableHead><TableHead>{zh ? "最新版本" : "Latest"}</TableHead>
          <TableHead>{zh ? "关联授权" : "Assignments"}</TableHead><TableHead>{zh ? "更新时间" : "Updated"}</TableHead>
          <TableHead>{t("actions")}</TableHead>
        </TableRow></TableHeader><TableBody>
          {paging.items.length === 0 ? <TableEmptyRow colSpan={6} title={empty} /> : paging.items.map(item => {
            const active = publishedSkill(item)
            const hasNewer = Boolean(item.active_version && item.latest_version !== item.active_version)
            return <TableRow key={item.id}>
              <TableCell className="min-w-60 max-w-lg whitespace-normal">
                <div className="break-all font-semibold text-foreground">{item.name}</div>
                <p className="mt-0.5 line-clamp-2 break-words text-[12.5px] text-muted-foreground">{item.description}</p>
              </TableCell>
              <TableCell>{item.active_version ? <Tag color="success">v{item.active_version}</Tag> : <Tag>{zh ? "未发布" : "Unpublished"}</Tag>}</TableCell>
              <TableCell><span className="inline-flex items-center gap-1.5 font-mono text-xs">{`v${item.latest_version}`}{hasNewer && <span className="size-1.5 rounded-full bg-[hsl(var(--warning))]" title={zh ? "存在未发布的新版本" : "Newer unpublished version available"} />}</span></TableCell>
              <TableCell><span className={item.grant_count > 0 ? "font-semibold text-primary tabular-nums" : "text-muted-foreground tabular-nums"}>{item.grant_count}</span></TableCell>
              <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">{formatDateTime(item.updated_at)}</TableCell>
              <TableCell><div className="flex flex-wrap gap-2">
                <Button size="small" onClick={event => { trigger.current = event.currentTarget; setNotice(null); setTarget({ id: item.id }) }}>{zh ? "查看版本" : "Versions"}</Button>
                {onAuthorize && active && <Button size="small" onClick={event => {
                  trigger.current = event.currentTarget
                  setNotice(null)
                  setGrant({ skill: active, published: false })
                }}>{zh ? "授权给客户端" : "Grant client access"}</Button>}
              </div></TableCell>
            </TableRow>
          })}
        </TableBody></Table>
      </ListViewport>
      <ListPagination paging={paging} t={t} />
    </RemainingList>
    {upload && <SkillUploadDialog locale={locale} t={t} onClose={() => setUpload(false)} onUploaded={item => {
      setUpload(false)
      setQuery("")
      setNotice(item.created ? "uploaded" : "existing")
      setTarget({ id: item.id, digest: item.digest })
      void load()
    }} />}
    {target && <SkillVersionDialog target={target} locale={locale} t={t} onClose={() => setTarget(null)}
      onChanged={skill => {
        setTarget(null)
        setNotice(skill ? "published" : "disabled")
        if (skill && onAuthorize) setGrant({ skill, published: true })
        void load()
      }} />}
    {grant && onAuthorize && <SkillClientGrantDialog {...grant} locale={locale} t={t} onAuthorize={onAuthorize}
      returnFocus={trigger.current} onClose={() => setGrant(null)} onRefresh={() => void load()} />}
  </div>
}
