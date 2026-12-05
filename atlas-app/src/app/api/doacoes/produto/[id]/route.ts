/**
 * API de uma doação de produto específica (RF_F3 - Receber doação de produto)
 * DELETE /api/doacoes/produto/:id -> exclui a doação e estorna do estoque o que ela somou
 */

import { ReceberDoacaoProdutoController } from '@/server/ReceberDoacaoProdutoController';
import { respostaDeErro } from '@/server/http';

// Nesta versão do Next.js, "params" é uma Promise e precisa de await
type Contexto = { params: Promise<{ id: string }> };

export async function DELETE(_request: Request, { params }: Contexto) {
  try {
    const { id } = await params;
    await new ReceberDoacaoProdutoController().excluir(id);
    return Response.json({ mensagem: 'Doação excluída e estoque estornado.' });
  } catch (erro) {
    return respostaDeErro(erro);
  }
}
