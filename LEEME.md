# Telón de Acero 1975 · v3 en línea (16 vs 16)

Archivos:
- index.html: el juego, con el modo en línea encendido.
- server.js: el servidor que entrega el juego y conecta a los jugadores.
- package.json: le dice a Render cómo arrancar el servidor.

Para ponerlo en internet gratis:
1. Sube los tres archivos sueltos a un repositorio público de GitHub (por ejemplo telon-de-acero).
2. En render.com: New > Web Service, elige ese repositorio y llena:
   Language: Node · Build Command: npm install · Start Command: npm start · Plan: Free.
3. Cuando diga Live, abre la dirección que termina en onrender.com.

Para jugar:
- Uno elige bando, escribe su nombre y toca CREAR PARTIDA. Ese es el anfitrión: si cierra el juego, la partida termina.
- Con "Copiar invitación" manda el enlace. Cada invitado elige su bando, el que quiera, y toca UNIRSE.
- Caben hasta 32 jugadores. Si un bando ya está lleno de jugadores, el siguiente entra al otro.
- Si nadie abrió la página en 15 minutos, tarda cerca de un minuto en despertar.
