import {isNumber} from "@/utils";
import {TYPES} from "@/models/Question";
import {transform} from "@/i18n/commons";

export default {
    exam: ({pluralize = false, capitalize = false} = {}) => transform("prova", [{pluralize, value: "provas"}, {capitalize}]),
    lesson: ({capitalize = false} = {}) => transform("aula", [{capitalize}]),
    "no.selected": ({entity = "", capitalize = false, male = false} = {}) => transform(male ? `nenhum ${entity}` : `nenhuma ${entity}`, [{capitalize}]),
    "entity.add": ({entity, capitalize = false} = {}) => transform(`adicionar ${entity}`, [{capitalize}]),
    "entity.create.error": (entity = "") => `Erro ao criar ${entity}`,
    "image.error": (options) => `Mínimo ${options.width}x${options.height} pixels`,
    "score.description": ({percent} = {}) => (isNumber(percent) ? `pontuar ${Number.parseInt(percent * 100, 10)}%` : ""),
    "question.type": ({type}) => `Questões do tipo ${{[TYPES.MULTI]: "Respostas Múltiplas"}[type] || "Resposta Única"}`,
    "secure.title": ({type}) => `${type.capitalize()} disponível apenas na Aplicação Segura`,
    "login.title": () => "Ensino com <strong>mais possibilidades</strong>",
    "plagiarism.info": ({percent}) => (
        <div>
            Cobertura de <strong>{percent}%</strong>
            <br />
            <div>Exemplo</div>
        </div>
    ),
    "room.only_pt": () => "Somente em português",
};
