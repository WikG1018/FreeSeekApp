# FreeSeek · Guia de uso

[FreeSeek](../locales/pt-BR/README.md) · [Usar na web](https://wikg1018.github.io/FreeSeekApp/) · [Guias](https://wikg1018.github.io/FreeSeekApp/pt-br/#guides) · [Outros idiomas](../README.md#languages)

## Baixar o FreeSeek

Use o APK no Android e o instalador x64 no Windows. O acesso pela web depende de o provedor aceitar conexões do navegador. [Versões e códigos de verificação](https://github.com/WikG1018/FreeSeekApp/releases/latest)

No iPhone ou iPad, abra a versão web no Safari e escolha Adicionar à Tela de Início no menu Compartilhar. Use o mesmo atalho nas próximas vezes e exporte um ZIP antes de mudar de navegador.

> O FreeSeek está disponível em 13 idiomas no Android, no Windows e na web. Você pode usar o idioma do sistema ou escolher outro no aplicativo.

## Idioma do aplicativo

Na web, abra **Configurações → Aparência e idioma → Idioma do aplicativo** e procure Português (Brasil). A primeira troca precisa de internet. Para voltar ao idioma do aparelho, selecione **Usar o idioma do sistema**. As conversas antigas permanecem no idioma original. Para receber respostas em português, peça isso na conversa.

## Como configurar sua chave de API do DeepSeek no FreeSeek

Para ler conversas antigas, você pode pular esta etapa. Para enviar mensagens, use sua própria conta de API do DeepSeek.

1. **Crie uma chave** Entre na plataforma oficial pelo link abaixo e acesse API Keys. Guarde a chave em particular e evite mostrá-la em conversas ou capturas de tela.
2. **Valide no aplicativo** Em “Configurações → Serviço de API”, abra o DeepSeek, cole a chave e toque em “Verificar e salvar”.
3. **Faça um teste curto** Em uma nova conversa, peça “Responda apenas sim”. Confira o uso na plataforma.
4. **Se a conexão falhar** Revise a chave e o saldo da API. Se o problema ocorrer apenas na web, experimente a versão para Android ou Windows.

O DeepSeek cuida das recargas e cobranças. A validação e a mensagem de teste podem consumir créditos.

[Ver o passo a passo](https://wikg1018.github.io/FreeSeekApp/pt-br/guides/deepseek-api-key/) · [Criar chave do DeepSeek](https://platform.deepseek.com/api_keys) · [Consultar o uso da API](https://platform.deepseek.com/usage) · [Preços do DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/)

Para usar um serviço compatível com a API da OpenAI, abra **Configurações → Serviço de API → Configuração avançada da API**, informe o endereço do serviço, a chave e o ID do modelo e selecione **Testar modelo**. Se só falhar na web, confira se o provedor permite solicitações deste site pelo navegador.

## Como continuar uma conversa ao atingir o limite do DeepSeek

Exporte a conversa no aplicativo oficial e continue com uma conta de API. A importação mantém o limite da conta original.

1. **Baixe o ZIP original** Nas configurações do DeepSeek, abra o gerenciamento de dados e solicite a exportação das conversas. Salve o ZIP sem extrair os arquivos.
2. **Abra no FreeSeek** Em “Configurações → Gerenciamento de dados → Importar histórico de conversas”, selecione o ZIP. Deixe o aplicativo aberto durante a importação de arquivos grandes.
3. **Confira as duplicatas** Duas conversas podem ter o mesmo título. Se aparecer um conflito, compare as datas e escolha a versão local ou a do backup antes de mesclar.
4. **Retome a última cena** Pesquise o nome de um personagem na barra lateral e confira a última resposta. Valide sua chave em “Configurações → Serviço de API”. Se algum anexo ficou fora da exportação, envie o original de novo quando precisar.

   > Quais são as duas pistas que ficaram em aberto no último capítulo? Espere eu escolher uma antes de escrever a próxima cena.

A importação e a leitura ocorrem no dispositivo. Ao enviar uma pergunta, o provedor recebe o contexto relevante e registra o uso da API.

[Ver o passo a passo](https://wikg1018.github.io/FreeSeekApp/pt-br/guides/import-deepseek/) · [Preços do DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/)

## Pesquisar e organizar conversas longas

Digite um trecho na barra lateral e toque no resultado para voltar à mensagem. Para encontrar imagens, ative **Buscar** e descreva o que procura. Você também pode recortar uma foto e enviar só a parte que interessa. O serviço de busca recebe o texto ou a imagem selecionada.

No menu da conversa na barra lateral, escolha **Resumir e comprimir contexto**. Em **Intervalo do resumo**, mantenha as últimas mensagens na íntegra ou escolha um trecho só para esta vez. O resumo consome a cota do modelo. O texto original fica no aparelho. Se um trecho falhar, o FreeSeek mantém esse texto e continua a partir do próximo.

Em **Configurações → Memória e agentes**, revise as preferências salvas, desligue a organização automática ou apague uma lembrança específica. As informações relevantes para a pergunta podem ser enviadas ao modelo.

No computador, abra **Configurações → Memória (experimental)**. Novas conexões personalizadas começam sem acesso à memória. Você pode autorizar cada uma em **Detalhes da memória**. Inicie as tarefas do Agent no celular. No computador, você pode consultar o histórico e os arquivos importados.

## Como narrar uma história do DeepSeek com o Xiaomi MiMo

Comece com uma conversa curta entre dois personagens. Confira as vozes, o idioma e a pronúncia antes de ouvir o capítulo inteiro.

1. **Escolha a leitura por personagem** Em “Configurações → Preferências da conversa → Modo de leitura”, selecione “Vozes de personagens”. Você pode manter o DeepSeek para escrever.
2. **Conecte o MiMo** Em “Serviço de voz”, escolha o Xiaomi MiMo. Para uma chave criada pelo link abaixo, selecione a API com pagamento por uso. Também dá para aproveitar uma conexão salva.
3. **Ouça uma cena** Teste o narrador e o protagonista, salve e envie o exemplo. Na resposta, toque em “Ler”.

   > No farol, Mina pergunta a Leo quem escreveu a carta. Identifique quem fala, escreva duas falas de cada um e acrescente uma frase do narrador.
4. **Associe apelidos** Abra a lista no alto da conversa e adicione o apelido ao personagem. Para mudar uma voz, edite a descrição e faça outro teste.

O serviço de voz recebe o texto e as instruções de narração. Os idiomas disponíveis variam conforme o modelo. O texto e o áudio podem ser cobrados separadamente.

[Ver o passo a passo](https://wikg1018.github.io/FreeSeekApp/pt-br/guides/mimo-tts/) · [Criar chave da Xiaomi](https://platform.xiaomimimo.com/#/console/api-keys) · [Preços do MiMo](https://mimo.mi.com/docs/en-US/price/pay-as-you-go)

## Como sincronizar conversas entre Android e Windows

Abra “Configurações → Gerenciamento de dados → Sincronizar dispositivos” nos dois dispositivos. Para uma transferência única, você também pode usar um arquivo ZIP.

1. **Na mesma rede Wi-Fi** Ative “Rede local” nos dois dispositivos. Escolha “Iniciar sincronização” em um e “Entrar na sincronização” no outro. Leia ou cole o código e confira os números antes de aceitar.
2. **Em redes diferentes** Em “Minha nuvem”, informe o endereço HTTPS do WebDAV, a conta e a senha de aplicativo. O painel do NAS e links de compartilhamento não servem como endereço WebDAV.
3. **Defina uma senha separada** Crie uma senha de sincronização com pelo menos 10 caracteres para criptografar a cópia. Use a mesma nos dois aparelhos. Sem ela não dá para recuperar a cópia criptografada.
4. **Verifique a última resposta** Na nuvem, use “Sincronizar agora” primeiro em um e depois no outro. Confira também os anexos. A sincronização automática requer uma primeira transferência bem-sucedida. Na rede local, os aparelhos precisam confiar um no outro.

A sincronização é opcional. Se editar a mesma conversa nos dois aparelhos, as duas versões serão mantidas. Excluir em um preserva a outra cópia. Configure as chaves de API em cada dispositivo. A nuvem pode cobrar pelo armazenamento.

[Ver o passo a passo](https://wikg1018.github.io/FreeSeekApp/pt-br/guides/sync-android-windows/)

## Antes de trocar de aparelho

Em **Configurações → Gerenciamento de dados → Exportar todas as conversas**, salve o ZIP em um local seguro fora do aparelho. No novo dispositivo, abra **Configurações → Gerenciamento de dados → Importar histórico de conversas** e escolha o ZIP sem descompactar. Confira a última resposta e os anexos antes de apagar os dados antigos. Configure a chave de API de novo.

Na web, a sincronização é manual, via WebDAV, e depende da permissão de acesso pelo navegador. Para conectar dois aparelhos pela rede local, use os aplicativos para Android ou Windows. O controle de outros aplicativos só está disponível no Android.

## Prepare um encontro do clube do livro com o Agent no celular

Comece pelo plano e confira a data e o lugar. Depois, peça ao Agent que faça o convite, a programação e a lista de inscrição.

1. **Ative o Agent no Android** Em “Configurações → Memória e agentes”, ative “Permitir a escolha do modo Agente”. Abra uma nova conversa, escolha Agent e selecione um modelo com suporte a ferramentas.
2. **Revise o plano** Escolha “Plano” e envie o exemplo. Ajuste o tempo e os campos da inscrição. Depois toque em “Executar este plano”.

   > Organize um encontro de uma hora no sábado às 16h na livraria à beira do rio. Crie um convite HTML, uma programação e um CSV só com apelido e título do livro. Mostre o plano primeiro.
3. **Acompanhe as etapas** Consulte o plano acima do campo de mensagem. Abra cada etapa na resposta para ver os detalhes. Se surgir uma pergunta, marque a opção e envie.
4. **Confira os arquivos** Abra os documentos e revise o horário, o local, a duração e as colunas da lista. Salve os originais antes de compartilhar.

O Agent vem desativado e pode fazer várias chamadas ao modelo em uma tarefa. Este exemplo dispensa acesso a outros aplicativos. Instale o ambiente somente quando precisar de Python ou Node.js.

[Ver o passo a passo](https://wikg1018.github.io/FreeSeekApp/pt-br/guides/mobile-agent/)

## Onde ficam as conversas?

Por padrão, as conversas e os anexos ficam no dispositivo. Ao enviar uma mensagem, você compartilha com o provedor o conteúdo necessário. É possível exportar um ZIP ou ativar a sincronização.

## Uso e custo

Os valores exibidos são estimativas. A geração do texto e a síntese de voz podem ter preços diferentes. Confira a tarifa do modelo de voz antes de ouvir um capítulo inteiro. [Ver os preços do MiMo](https://mimo.mi.com/docs/en-US/price/pay-as-you-go)

## Se o envio de uma foto falhar no iPhone

O indicador 2/2 mostra que você está vendo a segunda versão da resposta. Se houver um aviso de conversas não salvas, toque em **Fazer backup das conversas não salvas** e salve o ZIP em Arquivos antes de sair. Preserve os dados do site no Safari e o ícone da Tela de Início. Se o original não abrir, selecione a foto de novo com o botão +. Se o provedor recusar o envio, confira as permissões e os limites de arquivos.

Se o erro persistir, use **Configurações → Sobre o FreeSeek → Salvar diagnóstico em arquivo**. Informe horário, versão e passos para reproduzir o problema. Confira o arquivo antes de compartilhá-lo e mantenha chaves, fotos e conversas em sigilo. [GitHub Issues](https://github.com/WikG1018/FreeSeekApp/issues)

O FreeSeek é um cliente independente baseado no chat-demo do DeepSeek, sem vínculo com a empresa. [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo) · [MIT](https://github.com/WikG1018/FreeSeekApp/blob/master/LICENSE)
