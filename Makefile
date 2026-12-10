.PHONY: up down logs rebuild shell local

up:        ## build and start in the background
	docker compose up -d --build

down:      ## stop and remove the container
	docker compose down

logs:      ## follow the logs
	docker compose logs -f arena

rebuild:   ## rebuild from scratch (after changing requirements)
	docker compose build --no-cache && docker compose up -d

shell:     ## open a shell inside the running container
	docker compose exec arena sh

local:     ## run without Docker (needs: cd backend && pip install -r requirements.txt)
	cd backend && uvicorn app.main:app --reload --port 8000