import {transform} from "@/i18n/commons";

export default {
    "pt-BR": {
        lesson: ({capitalize = false} = {}) => transform("aula CMSP", [{capitalize}]),
    },
};
