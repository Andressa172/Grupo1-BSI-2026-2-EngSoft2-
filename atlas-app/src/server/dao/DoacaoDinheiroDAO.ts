// DAO - DoacaoDinheiro (RF_F11). Só executa SQL, sempre com parâmetros.
import type { ExecutorSQL } from './tipos';

// critérios da consulta, já prontos: o Model monta a partir do filtro e entrega ao DAO
export interface CriteriosConsultaDoacao {
  doadorId: number | null;
  somenteAnonimos: boolean;
  dataInicialIso: string | null;
  dataFinalIso: string | null;
}

export interface DoacaoDinheiroRegistro {
  id: number;
  doadorId: number;
  doador: string;
  data: string; // aaaa-mm-dd
  valor: number;
  formaRecebimento: string;
}

interface LinhaConsulta {
  id: number;
  doador_id: number;
  doador: string;
  data: string;
  valor: number;
  forma_recebimento: string;
}

export class DoacaoDinheiroDAO {
  // A conexão chega pelo construtor (quem cria o DAO é o Model, com a conexão que recebeu do Controller).
  // ExecutorSQL é só o NOME de um tipo (poderia se chamar Conexao; o nome é estético): está definido em
  // dao/tipos.ts e diz "qualquer objeto que tenha o método query(sql, parametros)". Assim o DAO não sabe se
  // a conexão é o pool normal ou o client de uma transação em aberto: só executa o SQL nela.
  constructor(private readonly executor: ExecutorSQL) {}

  async inserir(doadorId: number, valor: number, formaRecebimento: string, dataIso: string): Promise<number> {
    const resultado = await this.executor.query<{ id: number }>(
      `INSERT INTO doacao_dinheiro (doador_id, valor, forma_recebimento, data)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [doadorId, valor, formaRecebimento, dataIso]
    );
    return resultado.rows[0].id;
  }

  async consultar(criterios: CriteriosConsultaDoacao): Promise<DoacaoDinheiroRegistro[]> {
    const condicoes: string[] = [];
    const parametros: unknown[] = [];

    const doadorId = criterios.doadorId;
    if (doadorId !== null) {
      parametros.push(doadorId);
      condicoes.push(`d.doador_id = $${parametros.length}`);
    }
    if (criterios.somenteAnonimos) condicoes.push('doa.anonimo = true');
    const de = criterios.dataInicialIso;
    if (de !== null) {
      parametros.push(de);
      condicoes.push(`d.data::date >= $${parametros.length}::date`);
    }
    const ate = criterios.dataFinalIso;
    if (ate !== null) {
      parametros.push(ate);
      condicoes.push(`d.data::date <= $${parametros.length}::date`);
    }
    const where = condicoes.length > 0 ? `WHERE ${condicoes.join(' AND ')}` : '';

    const resultado = await this.executor.query<LinhaConsulta>(
      `SELECT d.id, d.doador_id, doa.nome AS doador, to_char(d.data, 'YYYY-MM-DD') AS data,
              d.valor::float8 AS valor, d.forma_recebimento
         FROM doacao_dinheiro d
         JOIN doador doa ON doa.id = d.doador_id
         ${where}
        ORDER BY d.data DESC, d.id DESC`,
      parametros
    );
    return resultado.rows.map((l) => ({
      id: l.id,
      doadorId: l.doador_id,
      doador: l.doador,
      data: l.data,
      valor: l.valor,
      formaRecebimento: l.forma_recebimento,
    }));
  }
}
