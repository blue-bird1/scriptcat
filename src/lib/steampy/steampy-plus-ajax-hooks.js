export function installSteamPyAjaxHooks({ ajaxHooker, onHotGames }) {
  ajaxHooker.hook((request) => {
    if (request.url.includes("/xboot/steamGame/keyHot")) {
      request.response = (response) => {
        try {
          const data = JSON.parse(response.responseText);
          onHotGames(data);
          response.responseText = JSON.stringify(data);
        } catch (error) {
          console.error("keyHot接口数据处理失败：", error);
        }
      };
    }
    return request;
  });
}
