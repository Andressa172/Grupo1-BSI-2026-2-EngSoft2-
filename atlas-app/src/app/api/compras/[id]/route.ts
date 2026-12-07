/**
 * API de uma compra específica (RF_F2 - Lançar entrada de compras)
 * DELETE /api/compras/:id -> exclui a compra e estorna do estoque o que ela somou
 * Só o Gerente autenticado (cabeçalho x-usuario-id) pode excluir compras (RF_F2).
 */

import { exigirGerente } from '@/server/auth';
import { LancarEntradaCompraController } from '@/server/LancarEntradaCompraController';
import { respostaDeErro } from '@/server/http';

// Nesta versão do Next.js, "params" é uma Promise e precisa de await
type Contexto = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, { params }: Contexto) {
  try {
    await exigirGerente(request, undefined, 'excluir compras');
    const { id } = await params;
    await new LancarEntradaCompraController().excluir(id);
    return Response.json({ mensagem: 'Compra excluída e estoque estornado.' });
  } catch (erro) {
    return respostaDeErro(erro);
  }
}
