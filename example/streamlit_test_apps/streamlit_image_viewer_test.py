import warnings

import streamlit as st

from neoscope import ImageViewer, neoscope_routes, render_streamlit
from neoscope.base.streamlit import _HTTP_ENDPOINT_ENABLED
from neoscope.utils.image import checkerboard


def main() -> None:
    st.set_page_config(page_title="Test ImageViewer - Neoscope", layout="wide")
    st.title("Test CachedResource : ImageViewer")

    # Indicateur visuel du mode actif (HTTP streaming vs Inline fallback)
    if _HTTP_ENDPOINT_ENABLED:
        st.success("Mode actif : **Streaming binaire HTTP (`st.App` + `neoscope_routes`)**")
    else:
        st.warning("Mode actif : **Fallback inline (`streamlit run` sans routes HTTP)**")

    if "img_index" not in st.session_state:
        st.session_state.img_index = 0
    if "click_history" not in st.session_state:
        st.session_state.click_history = []
    if "preloaded_img" not in st.session_state:
        st.session_state.preloaded_img = None
    if "preloaded_key" not in st.session_state:
        st.session_state.preloaded_key = None

    col_viewer, col_side = st.columns([3, 1])

    with col_viewer:
        # Initialisation persistante (l'image initiale n'est générée qu'au premier montage)
        viewer = render_streamlit(
            ImageViewer(image=checkerboard((512, 512), color2="orange")),
            key="main_image_viewer",
        )

        # Si ImageViewer expose @event_subscribe("click") :
        def handle_image_click(y: float, x: float) -> None:
            st.session_state.click_history.append(
                f"Clic à (y={round(y)}, x={round(x)}) sur image #{st.session_state.img_index}"
            )

        viewer.on_click(handle_image_click)

    with col_side:
        st.subheader("Contrôles Python")
        st.write(f"**Image active :** `#{st.session_state.img_index}`")
        if viewer.image is not None:
            st.write(f"**Dimensions :** `{viewer.image.shape}`")
        st.write(f"**Domain :** `{viewer.domain}`")

        if st.button("Reset View", use_container_width=True):
            viewer.reset_view()
            st.rerun()

        if st.button("Changer d'image (512×512)", use_container_width=True):
            st.session_state.img_index += 1
            color = ["orange", "green", "teal"][st.session_state.img_index % 3]
            viewer.image = checkerboard((512, 512), color2=color)
            st.rerun()

        if st.button("Charger grande image (2048×2048)", use_container_width=True):
            st.session_state.img_index += 1
            viewer.image = checkerboard((2048, 2048), color2="red")
            st.rerun()

        if st.button("Charger très grande image (3072×3072)", use_container_width=True):
            st.session_state.img_index += 1
            viewer.image = checkerboard((3072, 3072), color2="brown")
            st.rerun()

        st.divider()
        st.subheader("Test Preload")

        if st.button("1. Précharger image (3072×3072)", use_container_width=True):
            big_img = checkerboard((3072, 3072), color2="purple")
            with warnings.catch_warnings(record=True) as caught:
                warnings.simplefilter("always")
                rsc_key = viewer.preload("image", big_img)
            st.session_state.preloaded_img = big_img
            st.session_state.preloaded_key = rsc_key
            if caught:
                st.warning(str(caught[0].message))
            st.rerun()

        if st.session_state.preloaded_img is not None:
            st.caption(f"Clé préchargée : `{st.session_state.preloaded_key}`")
            if st.button("2. Afficher l'image préchargée", use_container_width=True):
                st.session_state.img_index += 1
                viewer.image = st.session_state.preloaded_img
                st.session_state.preloaded_img = None
                st.session_state.preloaded_key = None
                st.rerun()

        st.divider()
        st.subheader("Clics reçus")
        for msg in reversed(st.session_state.click_history[-8:]):
            st.text(f"• {msg}")


# Permet d'exécuter le même fichier via `streamlit run` OU directement via `python` avec `st.App`
if __name__ == "__main__":
    from streamlit.runtime import exists

    if exists():
        main()
    else:
        app = st.App(__file__, routes=[*neoscope_routes()])
        app.run()
