import type { Attachment } from '../types'

export function fit(width:number,height:number) {
  const scale = Math.min(1,1400/Math.max(width,height))
  return [Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale))]
}
const formats = new Map([['image/png','png'],['image/jpeg','jpg'],['image/gif','gif'],['image/webp','webp']])
export async function prepare(file:Blob, slug:string):Promise<Attachment> {
  if (!formats.has(file.type)) throw new Error('请选择 PNG、JPEG、WebP 或 GIF 截图。')
  let blob = file
  const bitmap = await createImageBitmap(file)
  try {
    if (file.size > 1024*1024) {
      const canvas = document.createElement('canvas')
      ;[canvas.width,canvas.height] = fit(bitmap.width,bitmap.height)
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('浏览器无法压缩这张图片。')
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
      for (const quality of [.9,.76,.58]) {
        blob = await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b => b ? resolve(b) : reject(new Error('压缩失败，请换一张图片。')), 'image/webp',quality))
        if (blob.size <= 1024*1024) break
      }
    }
  } finally { bitmap.close() }
  const path = `assets/${new Date().getFullYear()}/${slug}/img-${crypto.randomUUID()}.${formats.get(blob.type)}`
  return {path,blob}
}
