// @vitest-environment jsdom
import {expect,it,vi} from 'vitest'
import {fit,prepare} from '../site/services/images'

it('横竖图长边限宽，小图不放大',()=>{
  expect(fit(4000,2000)).toEqual([1400,700]);expect(fit(800,1600)).toEqual([700,1400]);expect(fit(600,400)).toEqual([600,400])
})
it('截图超过 1MiB 走 Canvas，Blob 与仓库路径分离',async()=>{
  const close=vi.fn(),drawImage=vi.fn(),bitmap={width:2800,height:1600,close}
  vi.stubGlobal('createImageBitmap',async()=>bitmap)
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage} as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype,'toBlob').mockImplementation(cb=>cb(new Blob(['webp'],{type:'image/webp'})))
  const file=new Blob([new Uint8Array(1024*1024+1)],{type:'image/png'})
  const image=await prepare(file,'hello')
  expect(drawImage).toHaveBeenCalledWith(bitmap,0,0,1400,800)
  expect(image.path).toMatch(/^assets\/\d{4}\/hello\/img-[\w-]+\.webp$/)
  expect(image.blob.size).toBeLessThan(file.size)
  expect(close).toHaveBeenCalledOnce()
  const small=new Blob(['1'],{type:'image/png'})
  expect((await prepare(small,'hello')).blob).toBe(small)
  await expect(prepare(new Blob(['html'],{type:'text/html'}),'hello')).rejects.toThrow()
  vi.restoreAllMocks();vi.unstubAllGlobals()
})
