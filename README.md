# PersonaStudio 3D

Convierte la foto de cualquier persona real en un personaje 3D volumétrico animado con iluminación PBR fotorrealista, sombras proyectadas, entorno HDRI y exportación directa a PNG / Video WebM — 100% local en el navegador con **Three.js + Vite** y sin costo de API.

## Características
- **Foto Real → Persona 3D Animada**: recorte automático de fondo, malla 3D volumétrica con esqueleto de 15 huesos, síntesis automática de mapas PBR (`normalMap`, `roughnessMap`) y sombreado sólido con AO horneado.
- **6 Acciones Animadas**: *Quieto / Respira*, *Caminando*, *Bailando*, *Saludando*, *Presentando* y *Trotando*, con velocidad e intensidad ajustables.
- **Iluminación y Realismo**: 5 presets HDRI (*Estudio, Luz Día, Atardecer, Nublado, Noche*), luz clave orientable 360°, luz de contorno (*Rim*), ACES Filmic Tone Mapping y fondo personalizado.
- **Exportación**: PNG, PNG transparente y grabación de video WebM a 60fps.
- **Soporte local para Renderpeople FBX**: invierte automáticamente los mapas `gloss` a `roughness` para eliminar el aspecto plástico.

## Cómo ejecutarlo localmente
```bash
npm install
npm run dev
```
