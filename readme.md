# P2P Screen Share (Vencord Userplugin)



Plugin para o Vencord que permite transmitir tela e áudio diretamente para amigos via WebRTC/PeerJS, de forma independente dos servidores de transmissão do Discord.



## Funcionalidades

- **Seletor de tela e janela** com pré-visualização (miniaturas).

- **Controle de qualidade:** escolha entre 720p, 1080p ou 1440p e 15, 30 ou 60 FPS.

- **Seletor de fonte de áudio:** áudio do sistema, sem áudio ou dispositivos virtuais.

- **Detecção automática da call:** lista quem está na mesma call de voz para assistir com 1 clique.

- **Player avançado:** painel arrastável, minimizável, redimensionável, tela cheia e modo **Pop-out** (Picture-in-Picture para arrastar para outro monitor).

- **Simultâneo:** permite transmitir sua tela e assistir a de um amigo ao mesmo tempo.



## Instalação Rápida (Recomendado)



Não precisa instalar Node.js nem compilar nada — basta já ter o Vencord instalado no Discord oficial:



1. Baixe o arquivo **`dist.zip`** na aba [Releases](https://github.com/samuellfz/vencord-p2p-screenshare/releases) deste repositório.

2. **Feche o Discord completamente** .

3. Aperte `Win + R`, digite `%appdata%\Vencord` e aperte Enter.

4. Substitua a pasta **`dist`** que está lá pela pasta `dist` de dentro do `.zip`.

5. Abra o Discord, vá em **Configurações > Vencord > Plugins** e ative o **P2PScreenShare**.

6. *(Importante)* Em **Configurações > Vencord > Updater**, desative as atualizações automáticas para o Vencord não sobrescrever o plugin.



## Instalação (Build do Vencord)



Para quem prefere compilar a partir do código-fonte do Vencord:



1. **Baixe o plugin** para a pasta de userplugins do seu Vencord:

   ```bash

   cd src/userplugins

   git clone https://github.com/samuellfz/vencord-p2p-screenshare.git p2pScreenShare

   ```



2. **Instale o PeerJS** na raiz do projeto Vencord:

   ```bash

   pnpm add peerjs

   ```



3. **Libere o domínio do PeerJS no CSP:**

   Abra o arquivo `src/main/csp/index.ts` e adicione o domínio `*.peerjs.com` às políticas permitidas (`connect-src`).



4. **Compile e reinicie o Discord completamente:**

   ```bash

   pnpm build

   ```




5. Ative o **P2PScreenShare** em **Configurações > Vencord > Plugins**.



## Observações Importantes

- **CGNAT / Tela preta em 0:00:** Se o vídeo ficar carregando infinitamente em `0:00`, a operadora de internet está bloqueando a conexão P2P direta (CGNAT). Para resolver, utilize uma rede virtual (como Radmin VPN ou ZeroTier) com seu amigo ou configure um servidor TURN no código.

- **Áudio isolado de um aplicativo:** Para transmitir apenas o som de um jogo ou navegador sem eco da call, direcione o app para uma entrada virtual (Voicemeeter / VB-Cable) e selecione-a no campo de áudio do plugin.

- **Privacidade:** Por ser uma conexão P2P direta, o endereço IP pode ficar visível entre quem transmite e quem assiste. Use apenas com pessoas de confiança.