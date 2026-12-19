/** Reduz foto de celular antes do envio; o que nao e imagem passa igual. */
export async function comprimirImagemSeNecessario(arquivo: File): Promise<File> {
  if (!arquivo.type.startsWith('image/') || arquivo.type === 'image/svg+xml') {
    return arquivo
  }

  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = (event) => {
      const img = new Image()
      img.onload = () => {
        const maxDim = 1920
        let { width, height } = img
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width)
            width = maxDim
          } else {
            width = Math.round((width * maxDim) / height)
            height = maxDim
          }
        }

        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          resolve(arquivo)
          return
        }

        ctx.drawImage(img, 0, 0, width, height)
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              resolve(arquivo)
              return
            }
            const compFile = new File([blob], arquivo.name.replace(/\.[^.]+$/, '.jpg'), {
              type: 'image/jpeg',
              lastModified: Date.now()
            })
            resolve(compFile)
          },
          'image/jpeg',
          0.82
        )
      }
      img.onerror = () => resolve(arquivo)
      img.src = event.target?.result as string
    }
    reader.onerror = () => resolve(arquivo)
    reader.readAsDataURL(arquivo)
  })
}
