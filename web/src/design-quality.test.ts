import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const provider=readFileSync(new URL('./components/console-design-provider.tsx',import.meta.url),'utf8')
const base=readFileSync(new URL('./index.css',import.meta.url),'utf8')
const shell=readFileSync(new URL('./console-workspace.css',import.meta.url),'utf8')
function luminance(hex:string) {
 const rgb=hex.slice(1).match(/../g)!.map(v=>parseInt(v,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
 return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722
}
function contrast(a:string,b:string){const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)}
function themeColor(source:string,token:string,dark:boolean) {
 const match=source.match(new RegExp(token+': mode === "dark" \\? "(#[0-9a-f]{6})" : "(#[0-9a-f]{6})"'))!
 expect(match,token).not.toBeNull()
 return match[dark?1:2]
}
function cssColor(block:string,token:string) {
 const match=block.match(new RegExp('--'+token+': ([\\d.]+) ([\\d.]+)% ([\\d.]+)%;'))!
 const [h,s,l]=[Number(match[1]),Number(match[2])/100,Number(match[3])/100]
 const a=s*Math.min(l,1-l)
 return '#'+[0,8,4].map(n=>{
  const k=(n+h/30)%12
  return Math.round(255*(l-a*Math.max(-1,Math.min(k-3,9-k,1)))).toString(16).padStart(2,'0')
 }).join('')
}
describe('console visual quality guardrails (source checks, not visual acceptance)',()=>{
 it.each(['Success','Warning','Error'])('%s text tokens retain 4.5:1 contrast on their theme surfaces',role=>{
  const match=provider.match(new RegExp(`color${role}: mode === "dark" \\? "(#[0-9a-f]+)" : "(#[0-9a-f]+)"`))!
  expect(match).not.toBeNull()
  expect(contrast(match[1],themeColor(provider,'colorBgContainer',true))).toBeGreaterThanOrEqual(4.5)
  expect(contrast(match[2],'#ffffff')).toBeGreaterThanOrEqual(4.5)
 })
 it.each(['dark','light'])('%s primary actions and AntD button states retain 4.5:1 contrast',mode=>{
  const dark=mode==='dark'
  const block=base.match(dark?/\.dark\s*\{[^}]+\}/:/:root\s*\{[^}]+\}/)![0]
  expect(contrast(cssColor(block,'action-primary'),cssColor(block,'primary-foreground'))).toBeGreaterThanOrEqual(4.5)
  const button=provider.slice(provider.indexOf('Button: {'),provider.indexOf('Tabs: {'))
  const text=themeColor(button,'primaryColor',dark)
  for (const token of ['colorPrimary','colorPrimaryHover','colorPrimaryActive']) {
   const fill=themeColor(button,token,dark)
   expect(contrast(fill,text),token).toBeGreaterThanOrEqual(4.5)
   expect(contrast(fill,themeColor(provider,'colorBgContainer',dark)),token).toBeGreaterThanOrEqual(4.5)
  }
 })
 it('fixed columns retain an opaque row hover background in both themes',()=>{
  for (const dark of [true,false]) {
   expect(themeColor(provider,'rowHoverBg',dark)).toMatch(/^#[0-9a-f]{6}$/)
  }
  expect(base).not.toMatch(/\.ant-table-tbody\s*>\s*tr:hover\s*>\s*td\s*\{[^}]*background/)
 })
 it('CJK sans fallback is shared by native and AntD controls',()=>{
  expect(base).toContain('"Noto Sans CJK SC"')
  expect(provider).toContain('"Noto Sans CJK SC"')
 })
 it('motion remains short, respects reduced motion and does not animate every row into place',()=>{
  expect(base).toContain('--motion-fast: 120ms')
  expect(shell).toContain('@media (prefers-reduced-motion: reduce)')
  expect(shell).toContain('animation-duration: .01ms !important')
  expect(shell).not.toMatch(/tbody[^}]*animation:/)
 })
})
