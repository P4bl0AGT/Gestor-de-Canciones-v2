# Gestor de Canciones v2 (PWA offline)

PWA para músicos con enfoque en:

- Conversión MIDI → vista de partitura textual.
- Editor de estructura por compases (intro, verso, coro, etc.).
- Extracción de acordes detectando 3+ notas simultáneas.
- Cambio de tonalidad (transposición por semitonos).
- Preferencia de notación con bemoles/sostenidos.
- Cifrado americano y cifrado numérico.
- Modo **Partitura** y modo **Chart** (estructura + acordes + letra).
- Almacenamiento local (`localStorage`) y exportación/importación JSON.
- Setlist para modo visualización.
- Soporte PWA con `manifest` + `service worker`.

## Ejecutar localmente

No requiere dependencias externas:

```bash
python3 -m http.server 4173
```

Luego abre: `http://localhost:4173`.

## Flujo sugerido

1. En **Modo edición**, crea una canción (tipo partitura o chart).
2. Si es tipo partitura, carga archivo MIDI.
3. Agrega secciones por rango de compases.
4. Opcional: agrega chart manual y letra.
5. Guarda localmente y/o exporta JSON.
6. En **Modo visualización**, transpón, cambia cifrado y arma setlist.

## Limitaciones actuales

- La representación de partitura es textual (por compases), no pentagrama gráfico.
- El parser MIDI soporta los eventos más comunes (note on/off y tempo meta).
- Edición colaborativa online no incluida (diseño 100% local/offline).
