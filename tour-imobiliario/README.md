# Tour imobiliário interativo

Página única (HTML, CSS e JS puros, sem build) que reproduz o fluxo de um tour de lançamento:

1. **Fachada**: o prédio ao entardecer, cada pavimento clicável, com lista lateral de disponibilidade.
2. **Andar**: zoom cinematográfico para a planta do pavimento, unidades com status (disponível, reservado, vendido).
3. **Unidade**: planta humanizada com pontos clicáveis por ambiente.
4. **Interiores**: galeria em tela cheia com Ken Burns, setas, miniaturas, minimapa e CTA.
5. **Rooftop**: caminho alternativo para o lazer (piscina, lounge, fitness, spa, gourmet, jardim).

Extras: tour automático, rotas por hash (`#andar-7`, `#apto-701-living`, `#rooftop-spa`), teclado (setas e Esc), swipe no mobile e formulário que monta a mensagem para o WhatsApp do consultor.

## Personalizar

Tudo fica no bloco `CFG` no início do script em `index.html`:

- `nome`, `whatsapp` (só dígitos com DDI), `andares`, `tipos` de planta.
- `interiores` e `lazer`: troque `img: ''` pelo caminho do render real (ex.: `img/living.jpg`). Sem imagem, a ilustração vetorial é usada.
- `status(f, k)`: hoje gera dados de exemplo; substitua pelo seu espelho de vendas.

Abra `index.html` direto no navegador ou sirva a pasta em qualquer hospedagem estática.
